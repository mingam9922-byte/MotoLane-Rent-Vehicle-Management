"""Complaints, damage disputes, inspection photos, maintenance, analytics and the audit trail."""
import io
from datetime import timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .auth import admin, customer, database, staff
from .bookings import booking
from .db import audit, now, stamp, transaction
from .payments import move

router = APIRouter(prefix="/api", tags=["Support, inspections and maintenance"])
FUEL_LEVELS = ("empty", "quarter", "half", "three-quarter", "full")
FUEL_CLAIM_CAP = 50000  # paise (₹500)
FUEL_POLICY = (
    "Return with the same fuel level you picked up with. If you refuel above that level, "
    "file a fuel claim with the receipt details and the shop can reimburse up to ₹500 to your wallet. "
    "If the tank comes back lower, the shop can add a fuel charge as a penalty."
)
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=600)]


class TicketInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["complaint", "damage_dispute", "fuel_claim"]
    booking_id: int | None = Field(default=None, gt=0)
    subject: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=120)]
    message: Text


class TicketDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["in_review", "resolved", "rejected"]
    response: Annotated[str, StringConstraints(strip_whitespace=True, max_length=600)] = ""
    refund: int = Field(default=0, ge=0, le=1_000_000)


class MaintenanceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    vehicle_id: int = Field(gt=0)
    issue: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=200)]


class MaintenanceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["open", "in_progress", "done"]
    cost: int = Field(default=0, ge=0, le=10_000_000)


TICKET_SELECT = """SELECT t.*,u.name AS customer,b.id AS bid,v.name AS vehicle,v.owner_id,b.damage_charge,b.damage_note,b.total
    FROM tickets t JOIN users u ON u.id=t.customer_id
    LEFT JOIN bookings b ON b.id=t.booking_id LEFT JOIN vehicles v ON v.id=b.vehicle_id"""


def visible(user):
    return {
        "customer": (" WHERE t.customer_id=?", (user["id"],)),
        "shopkeeper": (" WHERE v.owner_id=?", (user["id"],)),
        "admin": ("", ()),
    }[user["role"]]


def tickets_for(db, user):
    where, args = visible(user)
    return [dict(r) for r in db.execute(f"{TICKET_SELECT}{where} ORDER BY t.id DESC", args)]


@router.get("/tickets")
def list_tickets(user=Depends(customer), db=Depends(database)):
    return {"policy": FUEL_POLICY, "items": tickets_for(db, user)}


@router.get("/staff/tickets")
def staff_tickets(user=Depends(staff), db=Depends(database)):
    return tickets_for(db, user)


@router.post("/tickets", status_code=201)
def open_ticket(form: TicketInput, user=Depends(customer), db=Depends(database)):
    with transaction(db):
        if form.kind != "complaint" and not form.booking_id:
            raise HTTPException(422, "Choose the booking this is about.")
        if form.booking_id:
            row = booking(db, form.booking_id, user)
            if form.kind == "damage_dispute" and not row["damage_charge"]:
                raise HTTPException(409, "This booking has no repair deduction to dispute.")
            if form.kind == "fuel_claim" and row["status"] != "completed":
                raise HTTPException(409, "Fuel claims open after the vehicle is returned.")
            if db.execute(
                "SELECT 1 FROM tickets WHERE booking_id=? AND kind=? AND status IN ('open','in_review')",
                (form.booking_id, form.kind),
            ).fetchone():
                raise HTTPException(409, "You already have an open request of this kind for that booking.")
        ticket_id = db.execute(
            "INSERT INTO tickets(customer_id,booking_id,kind,subject,message,created_at) VALUES(?,?,?,?,?,?)",
            (user["id"], form.booking_id, form.kind, form.subject, form.message, stamp(now())),
        ).lastrowid
        audit(db, user, "ticket.open", f"#{ticket_id} {form.kind}")
    return {"id": ticket_id}


@router.post("/staff/tickets/{ticket_id}/decision")
def decide(ticket_id: int, form: TicketDecision, user=Depends(staff), db=Depends(database)):
    with transaction(db):
        row = db.execute(f"{TICKET_SELECT} WHERE t.id=?", (ticket_id,)).fetchone()
        if not row or (user["role"] == "shopkeeper" and row["owner_id"] != user["id"]):
            raise HTTPException(404, "Request not found.")
        if row["status"] in ("resolved", "rejected"):
            raise HTTPException(409, "This request is already closed.")
        if form.status in ("resolved", "rejected") and not form.response:
            raise HTTPException(422, "Write a short reply for the rider.")
        refund = form.refund if form.status == "resolved" else 0
        cap = {"damage_dispute": row["damage_charge"] or 0, "fuel_claim": FUEL_CLAIM_CAP,
               "complaint": row["total"] or 0}[row["kind"]]
        if refund and (row["kind"] == "complaint" and user["role"] != "admin"):
            raise HTTPException(403, "Only an administrator can refund a complaint.")
        if refund > cap:
            raise HTTPException(422, "That refund is above the limit for this kind of request.")
        if refund:
            move(db, "wallet", row["customer_id"], "refund", refund, f"ticket:{ticket_id}", row["booking_id"])
        closed = form.status in ("resolved", "rejected")
        db.execute(
            "UPDATE tickets SET status=?,response=?,refund=?,resolved_at=?,resolved_by=? WHERE id=?",
            (form.status, form.response, refund, stamp(now()) if closed else None, user["id"] if closed else None, ticket_id),
        )
        audit(db, user, f"ticket.{form.status}", f"#{ticket_id} refund {refund}")
    return {"status": form.status, "refund": refund}


# ---- inspection photos -------------------------------------------------------------------------

def clean_image(raw):
    try:
        picture = Image.open(io.BytesIO(raw))
        picture.verify()
        picture = Image.open(io.BytesIO(raw)).convert("RGB")
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(422, "Upload a JPG or PNG photo.") from None
    picture.thumbnail((1280, 1280))
    output = io.BytesIO()
    picture.save(output, format="JPEG", quality=78)
    return output.getvalue()


@router.post("/staff/bookings/{booking_id}/photos", status_code=201)
async def add_photo(
    booking_id: int, stage: Annotated[Literal["pickup", "return"], Form()],
    photo: Annotated[UploadFile, File()], fuel: Annotated[str, Form()] = "",
    note: Annotated[str, Form(max_length=200)] = "",
    user=Depends(staff), db=Depends(database),
):
    if fuel and fuel not in FUEL_LEVELS:
        raise HTTPException(422, "Choose a valid fuel level.")
    raw = await photo.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise HTTPException(413, "Photo is too large. Use one under 1 MB.")
    image = clean_image(raw)
    with transaction(db):
        row = booking(db, booking_id, user)
        if stage == "pickup" and row["status"] not in ("active", "completed"):
            raise HTTPException(409, "Pickup photos are added once the vehicle is handed over.")
        if stage == "return" and row["status"] != "completed":
            raise HTTPException(409, "Return photos are added after the return is recorded.")
        if db.execute("SELECT COUNT(*) FROM booking_photos WHERE booking_id=? AND stage=?",
                      (booking_id, stage)).fetchone()[0] >= 6:
            raise HTTPException(409, "You can attach up to six photos per stage.")
        photo_id = db.execute(
            "INSERT INTO booking_photos(booking_id,stage,fuel,note,image,mime,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
            (booking_id, stage, fuel, note.strip(), image, "image/jpeg", user["id"], stamp(now())),
        ).lastrowid
        audit(db, user, "photo.add", f"booking #{booking_id} {stage}")
    return {"id": photo_id}


def photo_list(db, booking_id):
    return [dict(r) for r in db.execute(
        "SELECT id,stage,fuel,note,created_at FROM booking_photos WHERE booking_id=? ORDER BY id", (booking_id,))]


@router.get("/bookings/{booking_id}/photos")
def my_photos(booking_id: int, user=Depends(customer), db=Depends(database)):
    booking(db, booking_id, user)
    return photo_list(db, booking_id)


@router.get("/staff/bookings/{booking_id}/photos")
def shop_photos(booking_id: int, user=Depends(staff), db=Depends(database)):
    booking(db, booking_id, user)
    return photo_list(db, booking_id)


@router.get("/photos/{photo_id}", response_class=Response, responses={200: {"content": {"image/jpeg": {}}}})
def photo_file(photo_id: int, user=Depends(customer), db=Depends(database)):
    return send_photo(db, photo_id, user)


@router.get("/staff/photos/{photo_id}", response_class=Response, responses={200: {"content": {"image/jpeg": {}}}})
def staff_photo_file(photo_id: int, user=Depends(staff), db=Depends(database)):
    return send_photo(db, photo_id, user)


def send_photo(db, photo_id, user):
    row = db.execute("SELECT booking_id,image,mime FROM booking_photos WHERE id=?", (photo_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Photo not found.")
    booking(db, row["booking_id"], user)
    return Response(row["image"], media_type=row["mime"], headers={"Cache-Control": "private, max-age=300"})


# ---- maintenance -------------------------------------------------------------------------------

MAINT_SELECT = """SELECT m.*,v.name AS vehicle,v.registration,v.owner_id,u.name AS shop
    FROM maintenance m JOIN vehicles v ON v.id=m.vehicle_id JOIN users u ON u.id=v.owner_id"""


@router.get("/staff/maintenance")
def list_maintenance(user=Depends(staff), db=Depends(database)):
    where, args = ("", ()) if user["role"] == "admin" else (" WHERE v.owner_id=?", (user["id"],))
    return [dict(r) for r in db.execute(f"{MAINT_SELECT}{where} ORDER BY m.status='done', m.id DESC", args)]


@router.post("/staff/maintenance", status_code=201)
def log_maintenance(form: MaintenanceInput, user=Depends(staff), db=Depends(database)):
    with transaction(db):
        vehicle = db.execute("SELECT owner_id FROM vehicles WHERE id=?", (form.vehicle_id,)).fetchone()
        if not vehicle or (user["role"] == "shopkeeper" and vehicle["owner_id"] != user["id"]):
            raise HTTPException(404, "Vehicle not found.")
        stamped = stamp(now())
        maintenance_id = db.execute(
            "INSERT INTO maintenance(vehicle_id,issue,created_by,created_at,updated_at) VALUES(?,?,?,?,?)",
            (form.vehicle_id, form.issue, user["id"], stamped, stamped),
        ).lastrowid
        # A vehicle under repair should not take new bookings.
        db.execute("UPDATE vehicles SET available=0 WHERE id=?", (form.vehicle_id,))
        audit(db, user, "maintenance.open", f"vehicle #{form.vehicle_id}: {form.issue}")
    return {"id": maintenance_id}


@router.patch("/staff/maintenance/{maintenance_id}")
def update_maintenance(maintenance_id: int, form: MaintenanceUpdate, user=Depends(staff), db=Depends(database)):
    with transaction(db):
        row = db.execute(f"{MAINT_SELECT} WHERE m.id=?", (maintenance_id,)).fetchone()
        if not row or (user["role"] == "shopkeeper" and row["owner_id"] != user["id"]):
            raise HTTPException(404, "Maintenance record not found.")
        db.execute("UPDATE maintenance SET status=?,cost=?,updated_at=? WHERE id=?",
                   (form.status, form.cost, stamp(now()), maintenance_id))
        if form.status == "done" and not db.execute(
            "SELECT 1 FROM maintenance WHERE vehicle_id=? AND status!='done' AND id!=?",
            (row["vehicle_id"], maintenance_id),
        ).fetchone():
            db.execute("UPDATE vehicles SET available=1 WHERE id=?", (row["vehicle_id"],))
        audit(db, user, f"maintenance.{form.status}", f"#{maintenance_id} {row['vehicle']} cost {form.cost}")
    return {"status": form.status}


# ---- admin: analytics and audit ---------------------------------------------------------------

def _daily(db, where, args):
    since = stamp(now() - timedelta(days=13))
    daily = {r["day"]: r["total"] for r in db.execute(
        f"""SELECT substr(b.created_at,1,10) AS day,SUM(b.total) AS total FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id
            WHERE b.status!='cancelled' AND b.created_at>=? {where} GROUP BY day""", (since, *args))}
    days = [(now() - timedelta(days=13 - i)).date().isoformat() for i in range(14)]
    return [{"day": d, "total": daily.get(d, 0)} for d in days]


REFUND_KINDS = "('refund','deposit_refund','gst_refund')"


@router.get("/admin/analytics")
def analytics(user=Depends(admin), db=Depends(database)):
    scalar = lambda sql, *a: db.execute(sql, a).fetchone()[0] or 0
    gst_net = -scalar("SELECT SUM(amount) FROM ledger WHERE kind IN ('gst','gst_refund')") \
        - scalar("SELECT SUM(amount) FROM account_ledger WHERE kind IN ('gst','gst_refund')")
    refunds = scalar(f"SELECT SUM(amount) FROM ledger WHERE kind IN {REFUND_KINDS}") \
        + scalar(f"SELECT SUM(amount) FROM account_ledger WHERE kind IN {REFUND_KINDS}")
    live = "b.status IN ('confirmed','active','completed')"
    return {
        "revenue_total": scalar("SELECT SUM(total) FROM bookings WHERE status IN ('confirmed','active','completed')"),
        "gst_collected": gst_net,
        "refunds_total": refunds,
        "penalties_paid": scalar("SELECT SUM(amount) FROM penalties WHERE status='paid'"),
        "penalties_pending": scalar("SELECT SUM(amount) FROM penalties WHERE status='pending'"),
        "repairs_deducted": scalar("SELECT SUM(damage_charge) FROM bookings"),
        "maintenance_cost": scalar("SELECT SUM(cost) FROM maintenance"),
        "advances_held": scalar("SELECT SUM(deposit) FROM bookings WHERE status IN ('confirmed','active')"),
        "bookings": {r["status"]: r["n"] for r in db.execute("SELECT status,COUNT(*) AS n FROM bookings GROUP BY status")},
        "open_tickets": scalar("SELECT COUNT(*) FROM tickets WHERE status IN ('open','in_review')"),
        "open_maintenance": scalar("SELECT COUNT(*) FROM maintenance WHERE status!='done'"),
        "pending_verifications": scalar("SELECT COUNT(*) FROM verifications WHERE status='pending'"),
        "customers": scalar("SELECT COUNT(*) FROM users WHERE role='customer'"),
        "shops": scalar("SELECT COUNT(*) FROM users WHERE role='shopkeeper'"),
        "new_customers": scalar("SELECT COUNT(*) FROM users WHERE role='customer' AND created_at>=?", stamp(now() - timedelta(days=14))),
        "fleet": {"total": scalar("SELECT COUNT(*) FROM vehicles"), "available": scalar("SELECT COUNT(*) FROM vehicles WHERE available=1"),
                  "on_road": scalar("SELECT COUNT(*) FROM bookings WHERE status='active'")},
        "daily": _daily(db, "", ()),
        "by_kind": [dict(r) for r in db.execute(
            f"SELECT v.kind,COUNT(*) AS trips,SUM(b.total) AS revenue FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id WHERE {live} GROUP BY v.kind")],
        "top_models": [dict(r) for r in db.execute(
            f"""SELECT v.name,COUNT(*) AS trips,SUM(b.total) AS revenue FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id
               WHERE {live} GROUP BY v.name ORDER BY revenue DESC LIMIT 5""")],
        "top_shops": [dict(r) for r in db.execute(
            f"""SELECT u.name,COUNT(*) AS trips,SUM(b.total) AS revenue FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id
               JOIN users u ON u.id=v.owner_id WHERE {live} GROUP BY u.id ORDER BY revenue DESC LIMIT 5""")],
        "recent": [dict(r) for r in db.execute("SELECT actor,action,detail,created_at FROM audit_log ORDER BY id DESC LIMIT 6")],
    }


@router.get("/staff/dashboard")
def shop_dashboard(user=Depends(staff), db=Depends(database)):
    """Shopkeeper's own numbers; an administrator sees the same view across every shop."""
    own = user["role"] == "shopkeeper"
    where, args = (" AND v.owner_id=?", (user["id"],)) if own else ("", ())
    when = stamp(now())
    soon = stamp(now() + timedelta(hours=24))
    one = lambda sql, *a: db.execute(sql, (*a, *args)).fetchone()[0] or 0
    rows = lambda sql, *a: [dict(r) for r in db.execute(sql, (*a, *args))]
    base = "FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id JOIN users c ON c.id=b.customer_id WHERE 1=1" + where
    live = "b.status IN ('confirmed','active','completed')"
    return {
        "fleet": {"total": one("SELECT COUNT(*) FROM vehicles v WHERE 1=1" + where),
                  "paused": one("SELECT COUNT(*) FROM vehicles v WHERE v.available=0" + where)},
        "active": one(f"SELECT COUNT(*) {base} AND b.status='active'"),
        "overdue": one(f"SELECT COUNT(*) {base} AND b.status='active' AND b.end_at<?", when),
        "pickups_24h": one(f"SELECT COUNT(*) {base} AND b.status='confirmed' AND b.end_at>? AND b.start_at<?", when, soon),
        "earn_today": one(f"SELECT SUM(b.total) {base} AND {live} AND b.created_at>=?", stamp(now().replace(hour=0, minute=0, second=0))),
        "earn_7d": one(f"SELECT SUM(b.total) {base} AND {live} AND b.created_at>=?", stamp(now() - timedelta(days=7))),
        "earn_total": one(f"SELECT SUM(b.total) {base} AND {live}"),
        "penalties_pending": one("SELECT SUM(p.amount) FROM penalties p JOIN bookings b ON b.id=p.booking_id JOIN vehicles v ON v.id=b.vehicle_id WHERE p.status='pending'" + where),
        "open_tickets": one("SELECT COUNT(*) FROM tickets t JOIN bookings b ON b.id=t.booking_id JOIN vehicles v ON v.id=b.vehicle_id WHERE t.status IN ('open','in_review')" + where),
        "open_maintenance": one("SELECT COUNT(*) FROM maintenance m JOIN vehicles v ON v.id=m.vehicle_id WHERE m.status!='done'" + where),
        "daily": _daily(db, where, args),
        "upcoming": rows(f"SELECT b.id,b.start_at,b.end_at,v.name AS vehicle,c.name AS customer {base} AND b.status='confirmed' AND b.end_at>? ORDER BY b.start_at LIMIT 6", when),
        "returns": rows(f"SELECT b.id,b.end_at,v.name AS vehicle,c.name AS customer {base} AND b.status='active' ORDER BY b.end_at LIMIT 6"),
        "top": rows(f"SELECT v.name,COUNT(*) AS trips,SUM(b.total) AS revenue {base} AND {live} GROUP BY v.name ORDER BY revenue DESC LIMIT 5"),
    }


class ManualRefund(BaseModel):
    model_config = ConfigDict(extra="forbid")
    booking_id: int = Field(gt=0)
    amount: int = Field(ge=100, le=10_000_000)
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=200)]


@router.get("/admin/refunds")
def refunds(user=Depends(admin), db=Depends(database)):
    automatic = [dict(r) for r in db.execute(
        f"""SELECT * FROM (
              SELECT 'Wallet' AS source,l.id,l.kind,l.amount,l.booking_id,l.created_at,u.name AS customer FROM ledger l JOIN users u ON u.id=l.user_id
              WHERE l.kind IN {REFUND_KINDS}
              UNION ALL
              SELECT 'Bank account',l.id,l.kind,l.amount,l.booking_id,l.created_at,u.name FROM account_ledger l JOIN users u ON u.id=l.user_id
              WHERE l.kind IN {REFUND_KINDS}) ORDER BY created_at DESC LIMIT 300""")]
    manual = [dict(r) for r in db.execute(
        """SELECT m.*,u.name AS customer,a.name AS admin FROM manual_refunds m JOIN users u ON u.id=m.customer_id
           JOIN users a ON a.id=m.created_by ORDER BY m.id DESC""")]
    bookings = [dict(r) for r in db.execute(
        """SELECT b.id,b.status,b.total,b.gst,b.deposit,v.name AS vehicle,u.name AS customer FROM bookings b
           JOIN vehicles v ON v.id=b.vehicle_id JOIN users u ON u.id=b.customer_id ORDER BY b.id DESC LIMIT 200""")]
    return {"automatic": automatic, "manual": manual, "bookings": bookings}


@router.post("/admin/refunds", status_code=201)
def issue_refund(form: ManualRefund, user=Depends(admin), db=Depends(database)):
    with transaction(db):
        row = db.execute("SELECT customer_id,total,gst,deposit FROM bookings WHERE id=?", (form.booking_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Booking not found.")
        if form.amount > row["total"] + row["gst"] + row["deposit"]:
            raise HTTPException(422, "A refund cannot be more than the rent, GST and advance of the booking.")
        refund_id = db.execute(
            "INSERT INTO manual_refunds(booking_id,customer_id,amount,reason,created_by,created_at) VALUES(?,?,?,?,?,?)",
            (form.booking_id, row["customer_id"], form.amount, form.reason, user["id"], stamp(now())),
        ).lastrowid
        move(db, "wallet", row["customer_id"], "refund", form.amount, f"manual-refund:{refund_id}", form.booking_id)
        audit(db, user, "refund.manual", f"booking #{form.booking_id} {form.amount}: {form.reason}")
    return {"id": refund_id}


@router.post("/admin/penalties/{penalty_id}/waive")
def waive_penalty(penalty_id: int, user=Depends(admin), db=Depends(database)):
    with transaction(db):
        row = db.execute("SELECT status,amount,reason FROM penalties WHERE id=?", (penalty_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Penalty not found.")
        if row["status"] != "pending":
            raise HTTPException(409, "Only a pending penalty can be waived.")
        db.execute("UPDATE penalties SET status='waived' WHERE id=?", (penalty_id,))
        audit(db, user, "penalty.waive", f"#{penalty_id} {row['amount']}: {row['reason']}")
    return {"status": "waived"}


@router.get("/admin/audit")
def audit_log(user=Depends(admin), db=Depends(database)):
    return [dict(r) for r in db.execute("SELECT * FROM audit_log ORDER BY id DESC LIMIT 300")]
