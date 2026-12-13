import io
import secrets
from datetime import timedelta
from datetime import datetime

import qrcode
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from .auth import app_settings, customer, database, staff
from .db import audit, now, stamp, transaction
from .fleet import available_slot, deposit_for, held_by_other, one_vehicle, price, time_window
from .payments import move
from .schemas import BookingInput, Extension, PayInput, PenaltyInput, Pickup, PickupConfirm, ReturnInput

router = APIRouter(prefix="/api", tags=["Bookings and penalties"])
BOOKING_SELECT = """SELECT b.*,v.name AS vehicle,v.photo,v.owner_id,v.location,u.name AS customer,
                           shop.name AS shop
                    FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id
                    JOIN users u ON u.id=b.customer_id JOIN users shop ON shop.id=v.owner_id"""
PENALTY_SELECT = """SELECT p.*,b.customer_id,v.owner_id,v.name AS vehicle,u.name AS customer
                    FROM penalties p JOIN bookings b ON b.id=p.booking_id
                    JOIN vehicles v ON v.id=b.vehicle_id JOIN users u ON u.id=b.customer_id"""


def booking(db, booking_id, user):
    row = db.execute(f"{BOOKING_SELECT} WHERE b.id=?", (booking_id,)).fetchone()
    if not row or (user["role"] == "customer" and user["id"] != row["customer_id"]) or (
        user["role"] == "shopkeeper" and user["id"] != row["owner_id"]
    ):
        raise HTTPException(404, "Booking not found.")
    return row


def penalty(db, penalty_id, user):
    row = db.execute(f"{PENALTY_SELECT} WHERE p.id=?", (penalty_id,)).fetchone()
    if not row or (user["role"] == "customer" and user["id"] != row["customer_id"]) or (
        user["role"] == "shopkeeper" and user["id"] != row["owner_id"]
    ):
        raise HTTPException(404, "Penalty not found.")
    return row


def booking_data(row, user):
    result = dict(row)
    otp, expires = result.pop("otp_code", None), result.pop("otp_expires_at", None)
    result.pop("otp_attempts", None)
    # Demo delivery: the OTP is shown on the rider's own screen (a real deployment would send an SMS).
    result["pickup_otp"] = otp if (
        user["role"] == "customer" and row["status"] == "confirmed" and otp and expires > stamp(now())
    ) else None
    if user["role"] != "customer" or row["status"] != "confirmed" or row["end_at"] <= stamp(now()):
        result.pop("pickup_code")
    return result


def list_bookings(db, user):
    where, args = {
        "customer": (" WHERE b.customer_id=?", (user["id"],)),
        "shopkeeper": (" WHERE v.owner_id=?", (user["id"],)),
        "admin": ("", ()),
    }[user["role"]]
    return [booking_data(r, user) for r in db.execute(f"{BOOKING_SELECT}{where} ORDER BY b.id DESC", args)]


def list_penalties(db, user):
    where, args = {
        "customer": (" WHERE b.customer_id=?", (user["id"],)),
        "shopkeeper": (" WHERE v.owner_id=?", (user["id"],)),
        "admin": ("", ()),
    }[user["role"]]
    return [dict(r) for r in db.execute(f"{PENALTY_SELECT}{where} ORDER BY p.id DESC", args)]


@router.get("/bookings")
def my_bookings(user=Depends(customer), db=Depends(database)):
    return list_bookings(db, user)


@router.get("/staff/bookings")
def staff_bookings(user=Depends(staff), db=Depends(database)):
    return list_bookings(db, user)


@router.post("/bookings", status_code=201)
def reserve(form: BookingInput, user=Depends(customer), db=Depends(database), settings=Depends(app_settings)):
    user_id = user["id"]
    with transaction(db):
        start, end = time_window(form.start_at, form.end_at)
        if not db.execute(
            "SELECT 1 FROM verifications WHERE user_id=? AND status='approved'", (user_id,),
        ).fetchone():
            raise HTTPException(403, "Complete licence and face verification before booking.")
        vehicle = one_vehicle(db, form.vehicle_id)
        if not (vehicle["available"] and vehicle["shop_enabled"]):
            raise HTTPException(409, "This vehicle is unavailable.")
        if form.expected_rate is not None and vehicle["rate"] != form.expected_rate:
            raise HTTPException(409, "The hourly rate changed. Refresh the fleet to see the new rate.")
        if not available_slot(db, vehicle["id"], start, end):
            raise HTTPException(409, "This vehicle is already reserved or overdue for the selected slot.")
        if held_by_other(db, vehicle["id"], start, end, user_id):
            raise HTTPException(409, "Another rider is booking this vehicle right now. Try pre-booking instead.")
        total = price(vehicle["rate"], form.start_at, form.end_at)
        deposit = deposit_for(vehicle["kind"])
        gst = settings.gst(total)
        booking_id = db.execute(
            """INSERT INTO bookings(customer_id,vehicle_id,start_at,end_at,rate,total,status,pickup_code,created_at,
                                    payment_method,deposit,gst)
               VALUES(?,?,?,?,?,?,'confirmed',?,?,?,?,?)""",
            (user_id, vehicle["id"], start, end, vehicle["rate"], total, secrets.token_urlsafe(24), stamp(now()),
             form.payment_method, deposit, gst),
        ).lastrowid
        move(db, form.payment_method, user_id, "rental", -total, f"rental:{booking_id}", booking_id)
        if gst:
            move(db, form.payment_method, user_id, "gst", -gst, f"gst:{booking_id}", booking_id)
        move(db, form.payment_method, user_id, "deposit", -deposit, f"deposit:{booking_id}", booking_id)
        db.execute("DELETE FROM holds WHERE user_id=?", (user_id,))
        db.execute(
            """UPDATE prebookings SET status='converted' WHERE customer_id=? AND model=? AND status='waiting'
               AND start_at=? AND end_at=?""", (user_id, vehicle["name"], start, end),
        )
        return booking_data(booking(db, booking_id, user), user)


def refund_booking(db, booking_id, user, settings):
    with transaction(db):
        row = booking(db, booking_id, user)
        if row["status"] == "cancelled":
            return booking_data(row, user)
        if row["status"] != "confirmed":
            raise HTTPException(409, "Only an uncollected booking can be cancelled.")
        if user["role"] == "customer" and row["start_at"] <= stamp(now()):
            raise HTTPException(409, "Cancellations are available before scheduled pickup.")
        method = row["payment_method"]
        move(db, method, row["customer_id"], "refund", row["total"], f"refund:{booking_id}", booking_id)
        if row["gst"] and settings.gst_refundable:
            move(db, method, row["customer_id"], "gst_refund", row["gst"], f"gst-refund:{booking_id}", booking_id)
        if row["deposit"]:
            move(db, method, row["customer_id"], "deposit_refund", row["deposit"], f"deposit-refund:{booking_id}", booking_id)
        db.execute("UPDATE bookings SET status='cancelled',deposit_returned=deposit WHERE id=?", (booking_id,))
        audit(db, user, "booking.cancel", f"#{booking_id}")
        return booking_data(booking(db, booking_id, user), user)


@router.post("/bookings/{booking_id}/cancel")
def cancel(booking_id: int, user=Depends(customer), db=Depends(database), settings=Depends(app_settings)):
    return refund_booking(db, booking_id, user, settings)


@router.post("/staff/bookings/{booking_id}/cancel")
def staff_cancel(booking_id: int, user=Depends(staff), db=Depends(database), settings=Depends(app_settings)):
    return refund_booking(db, booking_id, user, settings)


@router.post("/bookings/{booking_id}/extend")
def extend(booking_id: int, form: Extension, user=Depends(customer), db=Depends(database),
           settings=Depends(app_settings)):
    with transaction(db):
        row = booking(db, booking_id, user)
        if row["status"] not in ("active", "confirmed") or (
            row["status"] == "confirmed" and row["end_at"] <= stamp(now())
        ):
            raise HTTPException(409, "Only an upcoming or active rental can be extended.")
        start = datetime.fromisoformat(row["start_at"])
        _, end = time_window(start, form.end_at, future=False)
        if end == row["end_at"]:
            return booking_data(row, user)
        if end < row["end_at"] or end <= stamp(now()):
            raise HTTPException(422, "Choose a return time later than both the current time and booked return.")
        if not available_slot(db, row["vehicle_id"], row["end_at"], end, exclude=booking_id):
            raise HTTPException(409, "This vehicle has another booking during the extension.")
        total = price(row["rate"], start, form.end_at)
        gst = settings.gst(total)
        if total > row["total"]:
            move(db, row["payment_method"], user["id"], "extension", row["total"] - total,
                 f"extension:{booking_id}:{end}", booking_id)
            if gst > row["gst"]:
                move(db, row["payment_method"], user["id"], "gst", row["gst"] - gst,
                     f"gst-extension:{booking_id}:{end}", booking_id)
        db.execute("UPDATE bookings SET end_at=?,total=?,gst=? WHERE id=?", (end, total, max(gst, row["gst"]), booking_id))
        audit(db, user, "booking.extend", f"#{booking_id} until {end}")
        return booking_data(booking(db, booking_id, user), user)


@router.get("/bookings/{booking_id}/pickup-qr", response_class=Response, responses={200: {"content": {"image/png": {}}}})
def pickup_qr(booking_id: int, user=Depends(customer), db=Depends(database)):
    row = booking(db, booking_id, user)
    if row["status"] != "confirmed" or row["end_at"] <= stamp(now()):
        raise HTTPException(409, "The pickup QR is unavailable for this booking.")
    output = io.BytesIO()
    qrcode.make(f"MotoLane:{row['pickup_code']}").save(output, format="PNG")
    return Response(output.getvalue(), media_type="image/png", headers={"Cache-Control": "no-store"})


OTP_MINUTES = 5
OTP_TRIES = 5


@router.post("/staff/pickup")
def pick_up(form: Pickup, user=Depends(staff), db=Depends(database)):
    """Step 1: the shop scans the rider's QR. This sends the rider a one-time code (step 2 confirms it)."""
    code = form.code.removeprefix("MotoLane:")
    with transaction(db):
        match = db.execute("SELECT id FROM bookings WHERE pickup_code=?", (code,)).fetchone()
        if not match:
            raise HTTPException(404, "Pickup code not found.")
        row = booking(db, match["id"], user)
        current = stamp(now())
        if row["status"] == "active":
            return {"otp_required": False, "booking": booking_data(row, user)}
        if row["status"] != "confirmed" or not row["start_at"] <= current < row["end_at"]:
            raise HTTPException(409, "Pickup is only available during the booked slot.")
        if db.execute(
            "SELECT 1 FROM bookings WHERE vehicle_id=? AND status='active'", (row["vehicle_id"],),
        ).fetchone():
            raise HTTPException(409, "Check in the previous rental before handing over this vehicle.")
        otp = f"{secrets.randbelow(1_000_000):06d}"
        db.execute(
            "UPDATE bookings SET otp_code=?,otp_expires_at=?,otp_attempts=0 WHERE id=?",
            (otp, stamp(now() + timedelta(minutes=OTP_MINUTES)), row["id"]),
        )
        return {"otp_required": True, "booking_id": row["id"], "vehicle": row["vehicle"],
                "customer": row["customer"], "expires_in": OTP_MINUTES * 60}


@router.post("/staff/pickup/confirm")
def confirm_pickup(form: PickupConfirm, user=Depends(staff), db=Depends(database)):
    """Step 2: the shop types the OTP the rider reads out; only then is the vehicle handed over."""
    with transaction(db):
        row = booking(db, form.booking_id, user)
        if row["status"] == "active":
            return booking_data(row, user)
        if row["status"] != "confirmed":
            raise HTTPException(409, "This booking is not waiting for pickup.")
        if not row["otp_code"] or row["otp_expires_at"] <= stamp(now()):
            raise HTTPException(409, "The OTP expired. Scan the QR again to send a new one.")
        if row["otp_attempts"] >= OTP_TRIES:
            raise HTTPException(429, "Too many wrong OTPs. Scan the QR again to send a new one.")
        if not secrets.compare_digest(row["otp_code"], form.otp):
            db.execute("UPDATE bookings SET otp_attempts=otp_attempts+1 WHERE id=?", (row["id"],))
            db.commit()
            raise HTTPException(400, "That OTP is incorrect.")
        db.execute(
            "UPDATE bookings SET status='active',picked_up_at=?,otp_code=NULL,otp_expires_at=NULL WHERE id=?",
            (stamp(now()), row["id"]),
        )
        audit(db, user, "booking.pickup", f"#{row['id']} {row['vehicle']}")
        return booking_data(booking(db, row["id"], user), user)


def add_penalty(db, booking_id, amount, reason):
    return db.execute(
        "INSERT INTO penalties(booking_id,amount,reason,created_at) VALUES(?,?,?,?)",
        (booking_id, amount, reason, stamp(now())),
    ).lastrowid


@router.post("/staff/bookings/{booking_id}/return")
def return_vehicle(booking_id: int, form: ReturnInput | None = None, user=Depends(staff), db=Depends(database)):
    form = form or ReturnInput()
    with transaction(db):
        row = booking(db, booking_id, user)
        if row["status"] == "completed":
            return booking_data(row, user)
        if row["status"] != "active":
            raise HTTPException(409, "Pick up the vehicle before recording a return.")
        current = now()
        end = datetime.fromisoformat(row["end_at"])
        if current > end:
            add_penalty(db, booking_id, price(row["rate"], end, current), "Late return")
        deposit = row["deposit"]
        taken = min(form.damage_amount, deposit)
        if form.damage_amount > deposit:
            add_penalty(db, booking_id, form.damage_amount - deposit, f"Damage above advance: {form.damage_note or 'repair'}")
        back = deposit - taken
        if back:
            move(db, row["payment_method"], row["customer_id"], "deposit_refund", back,
                 f"deposit-return:{booking_id}", booking_id)
        db.execute(
            """UPDATE bookings SET status='completed',returned_at=?,deposit_returned=?,damage_charge=?,
               damage_note=? WHERE id=?""",
            (stamp(current), back, taken, form.damage_note, booking_id),
        )
        audit(db, user, "booking.return", f"#{booking_id} repair {taken} advance back {back}")
        return booking_data(booking(db, booking_id, user), user)


@router.get("/penalties")
def my_penalties(user=Depends(customer), db=Depends(database)):
    return list_penalties(db, user)


@router.get("/staff/penalties")
def staff_penalties(user=Depends(staff), db=Depends(database)):
    return list_penalties(db, user)


@router.post("/staff/bookings/{booking_id}/penalties", status_code=201)
def manual_penalty(booking_id: int, form: PenaltyInput, user=Depends(staff), db=Depends(database)):
    with transaction(db):
        row = booking(db, booking_id, user)
        if row["status"] not in {"active", "completed"}:
            raise HTTPException(409, "Penalties apply to picked-up rentals.")
        existing = db.execute(
            "SELECT id FROM penalties WHERE booking_id=? AND amount=? AND reason=? COLLATE NOCASE",
            (booking_id, form.amount, form.reason),
        ).fetchone()
        penalty_id = existing["id"] if existing else add_penalty(db, booking_id, form.amount, form.reason)
        audit(db, user, "penalty.add", f"booking #{booking_id} {form.amount}: {form.reason}")
        return dict(penalty(db, penalty_id, user))


@router.post("/penalties/{penalty_id}/pay")
def pay_penalty(penalty_id: int, form: PayInput | None = None, user=Depends(customer), db=Depends(database)):
    method = (form or PayInput()).method
    with transaction(db):
        row = penalty(db, penalty_id, user)
        if row["status"] == "pending":
            move(db, method, user["id"], "penalty", -row["amount"], f"penalty:{penalty_id}", row["booking_id"])
            db.execute("UPDATE penalties SET status='paid',paid_at=? WHERE id=?", (stamp(now()), penalty_id))
        return dict(penalty(db, penalty_id, user))
