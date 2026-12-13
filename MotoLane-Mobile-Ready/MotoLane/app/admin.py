from fastapi import APIRouter, Depends, HTTPException

from .auth import admin, database
from .db import audit, create_account, now, stamp, transaction
from .schemas import Enabled, NewAccount

router = APIRouter(prefix="/api/admin", tags=["Administration"])


@router.get("/users")
def accounts(user=Depends(admin), db=Depends(database)):
    return [dict(r) for r in db.execute(
        """SELECT u.id,u.name,u.email,u.role,u.enabled,u.created_at,
                  COALESCE(v.status,'unverified') AS verification
           FROM users u LEFT JOIN verifications v ON v.user_id=u.id ORDER BY u.id DESC""",
    )]


@router.post("/shopkeepers", status_code=201)
def create_shop(form: NewAccount, user=Depends(admin), db=Depends(database)):
    with transaction(db):
        if db.execute("SELECT 1 FROM users WHERE email=?", (form.email,)).fetchone():
            raise HTTPException(409, "An account already uses this email.")
        shop_id = create_account(db, form.name, form.email, form.password, "shopkeeper")
        audit(db, user, "account.create_shop", form.email)
    return {"id": shop_id}


@router.patch("/users/{user_id}")
def enable_account(user_id: int, form: Enabled, user=Depends(admin), db=Depends(database)):
    with transaction(db):
        account = db.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
        if not account:
            raise HTTPException(404, "Account not found.")
        if account["role"] == "admin":
            raise HTTPException(403, "Administrator accounts cannot be changed here.")
        if not form.enabled:
            open_booking = db.execute(
                """SELECT 1 FROM bookings b JOIN vehicles v ON v.id=b.vehicle_id
                   WHERE (b.customer_id=? OR v.owner_id=?)
                   AND (b.status='active' OR (b.status='confirmed' AND b.end_at>?)) LIMIT 1""",
                (user_id, user_id, stamp(now())),
            ).fetchone()
            if open_booking:
                raise HTTPException(409, "Close the account's ongoing bookings before disabling it.")
            db.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
        db.execute("UPDATE users SET enabled=? WHERE id=?", (form.enabled, user_id))
        audit(db, user, "account.enable" if form.enabled else "account.disable", f"user #{user_id}")
    return {"enabled": form.enabled}


@router.get("/payments")
def payments(user=Depends(admin), db=Depends(database)):
    return {
        "ledger": [dict(r) for r in db.execute(
            """SELECT l.*,u.name AS customer FROM ledger l JOIN users u ON u.id=l.user_id ORDER BY l.id DESC""",
        )],
        "account_ledger": [dict(r) for r in db.execute(
            """SELECT l.*,u.name AS customer FROM account_ledger l JOIN users u ON u.id=l.user_id ORDER BY l.id DESC""",
        )],
        "topups": [dict(r) for r in db.execute(
            """SELECT t.*,u.name AS customer FROM topups t JOIN users u ON u.id=t.user_id
               ORDER BY t.created_at DESC""",
        )],
    }
