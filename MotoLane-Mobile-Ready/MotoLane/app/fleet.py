import math
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query

from .auth import customer, database, staff
from .db import now, stamp, transaction
from .schemas import Enabled, HoldInput, PrebookInput, VehicleInput

router = APIRouter(prefix="/api", tags=["Fleet"])
OVERLAP = """(
    (start_at < :end AND end_at > :start)
    OR (status='active' AND end_at <= :now)
)"""
VEHICLE_SELECT = """SELECT v.id,v.name,v.kind,v.location,v.transmission,v.fuel,v.rate,v.photo,
                           v.available,v.owner_id,u.name AS shop,u.enabled AS shop_enabled
                    FROM vehicles v JOIN users u ON u.id=v.owner_id"""


DEPOSIT = {"scooter": 50000, "bike": 100000}  # refundable advance in paise: ₹500 / ₹1,000
HOLD_MINUTES = 5


def deposit_for(kind):
    return DEPOSIT.get(kind, 50000)


def held_by_other(db, vehicle_id, start, end, user_id=0):
    return db.execute(
        """SELECT 1 FROM holds WHERE vehicle_id=? AND user_id!=? AND expires_at>?
           AND start_at<? AND end_at>? LIMIT 1""",
        (vehicle_id, user_id, stamp(now()), end, start),
    ).fetchone() is not None


def free_unit(db, model, start, end, user_id=0):
    """First unit of this model that is free for the slot (not booked, not held by another rider)."""
    units = db.execute(
        f"{VEHICLE_SELECT} WHERE v.name=? AND v.available=1 AND u.enabled=1 ORDER BY v.id", (model,),
    ).fetchall()
    for unit in units:
        if available_slot(db, unit["id"], start, end) and not held_by_other(db, unit["id"], start, end, user_id):
            return unit
    return None


def time_window(start, end, *, future=True):
    if start.utcoffset() is None or end.utcoffset() is None:
        raise HTTPException(422, "Provide start and end times with a time zone.")
    if start.second or start.microsecond or end.second or end.microsecond:
        raise HTTPException(422, "Choose pickup and return times to the nearest minute.")
    if future and start < now():
        raise HTTPException(422, "Pickup has to be in the future.")
    if end <= start or end - start > timedelta(days=7):
        raise HTTPException(422, "Choose a duration greater than zero and at most seven days.")
    return stamp(start), stamp(end)


def price(rate, start, end):
    return math.ceil((end - start) / timedelta(hours=1)) * rate


def available_slot(db, vehicle_id, start, end, exclude=0):
    return db.execute(
        f"""SELECT 1 FROM bookings WHERE vehicle_id=:vehicle AND id!=:exclude
            AND status IN ('active','confirmed') AND {OVERLAP} LIMIT 1""",
        {"vehicle": vehicle_id, "start": start, "end": end, "now": stamp(now()), "exclude": exclude},
    ).fetchone() is None


def one_vehicle(db, vehicle_id):
    vehicle = db.execute(f"{VEHICLE_SELECT} WHERE v.id=?", (vehicle_id,)).fetchone()
    if not vehicle:
        raise HTTPException(404, "Vehicle not found.")
    return vehicle


def owned_vehicle(db, vehicle_id, user):
    row = one_vehicle(db, vehicle_id)
    if user["role"] == "shopkeeper" and row["owner_id"] != user["id"]:
        raise HTTPException(404, "Vehicle not found.")
    return row


@router.get("/vehicles")
def vehicles(
    kind: Literal["bike", "scooter"] | None = None,
    location: str = Query("", max_length=80),
    start_at: datetime | None = None,
    end_at: datetime | None = None,
    db=Depends(database),
):
    """Every listed unit, each flagged `slot_free`. Units that are taken stay visible so the
    app can offer a pre-booking for that model instead of hiding it."""
    params = {"location": location.strip(), "kind": kind, "now": stamp(now())}
    conditions = ["v.available=1", "u.enabled=1", "instr(lower(v.location),lower(:location))>0 OR :location=''"]
    if kind:
        conditions.append("v.kind=:kind")
    if (start_at is None) != (end_at is None):
        raise HTTPException(422, "Provide both pickup and return times.")
    if start_at and end_at:
        params["start"], params["end"] = time_window(start_at, end_at)
    else:
        # No slot chosen: judge availability for the next hour, so a unit someone has just booked
        # (or is renting out) stops counting as free.
        params["start"], params["end"] = stamp(now()), stamp(now() + timedelta(hours=1))
    busy = f"""EXISTS (SELECT 1 FROM bookings b WHERE b.vehicle_id=v.id
               AND b.status IN ('active','confirmed') AND {OVERLAP})
               OR EXISTS (SELECT 1 FROM holds h WHERE h.vehicle_id=v.id AND h.expires_at>:now
               AND h.start_at<:end AND h.end_at>:start)"""
    where = " AND ".join(f"({condition})" for condition in conditions)
    rows = db.execute(
        f"SELECT * FROM (SELECT v.id,v.name,v.kind,v.location,v.transmission,v.fuel,v.rate,v.photo,"
        f"v.available,v.owner_id,u.name AS shop,u.enabled AS shop_enabled,"
        f"CASE WHEN {busy} THEN 0 ELSE 1 END AS slot_free, "
        f"(SELECT MIN(b.start_at) FROM bookings b WHERE b.vehicle_id=v.id AND b.status='confirmed' "
        f"AND b.start_at>:now) AS next_booking_at "
        f"FROM vehicles v JOIN users u ON u.id=v.owner_id WHERE {where}) ORDER BY id", params,
    )
    result = []
    for row in rows:
        item = dict(row)
        item["deposit"] = deposit_for(item["kind"])
        result.append(item)
    return result


@router.post("/holds", status_code=201)
def create_hold(form: HoldInput, user=Depends(customer), db=Depends(database)):
    """Reserve one free unit of a model for five minutes while the rider pays."""
    with transaction(db):
        start, end = time_window(form.start_at, form.end_at)
        db.execute("DELETE FROM holds WHERE expires_at<=? OR user_id=?", (stamp(now()), user["id"]))
        unit = free_unit(db, form.model, start, end, user["id"])
        if not unit:
            raise HTTPException(409, "All units of this model are taken for that slot. You can pre-book it.")
        expires = stamp(now() + timedelta(minutes=HOLD_MINUTES))
        hold_id = db.execute(
            "INSERT INTO holds(user_id,vehicle_id,start_at,end_at,expires_at) VALUES(?,?,?,?,?)",
            (user["id"], unit["id"], start, end, expires),
        ).lastrowid
        return {"hold_id": hold_id, "vehicle_id": unit["id"], "expires_at": expires,
                "deposit": deposit_for(unit["kind"]), "rate": unit["rate"]}


def prebooking_status(db, row):
    if row["status"] != "waiting":
        return row["status"]
    if row["start_at"] <= stamp(now()):
        return "expired"
    return "ready" if free_unit(db, row["model"], row["start_at"], row["end_at"]) else "waiting"


@router.post("/prebookings", status_code=201)
def prebook(form: PrebookInput, user=Depends(customer), db=Depends(database)):
    with transaction(db):
        start, end = time_window(form.start_at, form.end_at)
        model = db.execute("SELECT kind FROM vehicles WHERE name=? LIMIT 1", (form.model,)).fetchone()
        if not model:
            raise HTTPException(404, "Vehicle model not found.")
        if free_unit(db, form.model, start, end, user["id"]):
            raise HTTPException(409, "This model is free for that slot. Book it directly.")
        existing = db.execute(
            """SELECT id FROM prebookings WHERE customer_id=? AND model=? AND start_at=? AND end_at=?
               AND status='waiting'""", (user["id"], form.model, start, end),
        ).fetchone()
        if existing:
            return {"id": existing["id"], "status": "waiting"}
        new_id = db.execute(
            "INSERT INTO prebookings(customer_id,model,kind,start_at,end_at,created_at) VALUES(?,?,?,?,?,?)",
            (user["id"], form.model, model["kind"], start, end, stamp(now())),
        ).lastrowid
        return {"id": new_id, "status": "waiting"}


@router.get("/prebookings")
def my_prebookings(user=Depends(customer), db=Depends(database)):
    rows = db.execute(
        "SELECT * FROM prebookings WHERE customer_id=? ORDER BY id DESC", (user["id"],),
    ).fetchall()
    return [{**dict(row), "status": prebooking_status(db, row)} for row in rows]


@router.post("/prebookings/{prebooking_id}/cancel")
def cancel_prebooking(prebooking_id: int, user=Depends(customer), db=Depends(database)):
    with transaction(db):
        row = db.execute(
            "SELECT * FROM prebookings WHERE id=? AND customer_id=?", (prebooking_id, user["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Pre-booking not found.")
        if row["status"] == "waiting":
            db.execute("UPDATE prebookings SET status='cancelled' WHERE id=?", (prebooking_id,))
        return {"id": prebooking_id, "status": "cancelled" if row["status"] == "waiting" else row["status"]}


@router.get("/staff/vehicles")
def staff_vehicles(user=Depends(staff), db=Depends(database)):
    where, args = ("", ()) if user["role"] == "admin" else (" WHERE v.owner_id=?", (user["id"],))
    select = VEHICLE_SELECT.replace("v.id,v.name", "v.id,v.registration,v.name", 1)
    return [dict(row) for row in db.execute(f"{select}{where} ORDER BY v.id", args)]


def vehicle_values(form):
    return (
        form.name, form.registration, form.kind, form.location, form.transmission, form.fuel, form.rate,
        form.photo or ("activa" if form.kind == "scooter" else "pulsar"), form.available,
    )


def reject_duplicate_registration(db, registration, except_id=0):
    if db.execute("SELECT 1 FROM vehicles WHERE registration=? AND id!=?", (registration, except_id)).fetchone():
        raise HTTPException(409, "A vehicle already uses this registration.")


@router.post("/staff/vehicles", status_code=201)
def add_vehicle(form: VehicleInput, user=Depends(staff), db=Depends(database)):
    if user["role"] != "shopkeeper":
        raise HTTPException(403, "Sign in as a shopkeeper to list a vehicle.")
    with transaction(db):
        reject_duplicate_registration(db, form.registration)
        vehicle_id = db.execute(
            """INSERT INTO vehicles(name,registration,kind,location,transmission,fuel,rate,photo,available,owner_id)
               VALUES(?,?,?,?,?,?,?,?,?,?)""",
            (*vehicle_values(form), user["id"]),
        ).lastrowid
        return dict(owned_vehicle(db, vehicle_id, user))


@router.put("/staff/vehicles/{vehicle_id}")
def edit_vehicle(vehicle_id: int, form: VehicleInput, user=Depends(staff), db=Depends(database)):
    with transaction(db):
        owned_vehicle(db, vehicle_id, user)
        reject_duplicate_registration(db, form.registration, vehicle_id)
        db.execute(
            """UPDATE vehicles SET name=?,registration=?,kind=?,location=?,transmission=?,fuel=?,
               rate=?,photo=?,available=? WHERE id=?""", (*vehicle_values(form), vehicle_id),
        )
        return dict(owned_vehicle(db, vehicle_id, user))


@router.patch("/staff/vehicles/{vehicle_id}/availability")
def vehicle_availability(vehicle_id: int, form: Enabled, user=Depends(staff), db=Depends(database)):
    with transaction(db):
        owned_vehicle(db, vehicle_id, user)
        db.execute("UPDATE vehicles SET available=? WHERE id=?", (form.enabled, vehicle_id))
        return dict(owned_vehicle(db, vehicle_id, user))
