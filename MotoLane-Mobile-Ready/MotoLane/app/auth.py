import hashlib
import hmac
import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .db import connect, create_account, now, password_hash, stamp, transaction
from .schemas import Login, NewAccount

router = APIRouter(prefix="/api", tags=["Accounts"])
bearer = HTTPBearer(auto_error=False)
DUMMY_HASH = password_hash("placeholder-password")


def database(request: Request):
    db = connect(request.app.state.settings.database)
    try:
        yield db
    finally:
        db.close()


def app_settings(request: Request):
    return request.app.state.settings


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def session_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db=Depends(database),
):
    if credentials:
        user = db.execute(
            """SELECT u.id,u.name,u.email,u.role,u.enabled FROM sessions s
               JOIN users u ON u.id=s.user_id
               WHERE s.token_hash=? AND s.expires_at>? AND u.enabled=1""",
            (token_hash(credentials.credentials), stamp(now())),
        ).fetchone()
        if user:
            return user
    raise HTTPException(401, "Please sign in to continue.", headers={"WWW-Authenticate": "Bearer"})


def role(*allowed):
    def require(user=Depends(session_user)):
        if user["role"] not in allowed:
            raise HTTPException(403, "This action is unavailable for your account role.")
        return user

    return require


customer = role("customer")
shopkeeper = role("shopkeeper")
admin = role("admin")
staff = role("shopkeeper", "admin")


def new_session(db, user_id):
    token = secrets.token_urlsafe(32)
    db.execute("DELETE FROM sessions WHERE expires_at<=?", (stamp(now()),))
    db.execute(
        "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)",
        (token_hash(token), user_id, stamp(now() + timedelta(hours=12))),
    )
    return token


@router.post("/auth/register", status_code=201)
def register(form: NewAccount, db=Depends(database)):
    with transaction(db):
        if db.execute("SELECT 1 FROM users WHERE email=?", (form.email,)).fetchone():
            raise HTTPException(409, "An account already uses this email.")
        user_id = create_account(db, form.name, form.email, form.password, "customer")
        return {"token": new_session(db, user_id)}


@router.post("/auth/login")
def login(form: Login, db=Depends(database)):
    user = db.execute("SELECT * FROM users WHERE email=?", (form.email,)).fetchone()
    stored = user["password_hash"] if user else DUMMY_HASH
    calculated = password_hash(form.password, stored.split(":")[0])
    if not (hmac.compare_digest(stored, calculated) and user and user["enabled"]):
        raise HTTPException(401, "The email or password is incorrect, or the account is disabled.")
    with transaction(db):
        return {"token": new_session(db, user["id"])}


@router.post("/auth/logout")
def logout(credentials: HTTPAuthorizationCredentials = Depends(bearer), user=Depends(session_user),
           db=Depends(database)):
    with transaction(db):
        db.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(credentials.credentials),))
    return {"signed_out": True}


@router.get("/me")
def profile(user=Depends(session_user), db=Depends(database)):
    result = dict(user)
    if user["role"] == "customer":
        verification = db.execute(
            """SELECT CASE WHEN status='pending' AND submitted_at<:cutoff THEN 'rejected' ELSE status END AS status,
                      licence_hint,
                      CASE WHEN status='pending' AND submitted_at<:cutoff
                           THEN 'Submission expired before review. Please submit again.' ELSE notes END AS notes,
                      submitted_at,reviewed_at
               FROM verifications WHERE user_id=:id""",
            {"cutoff": stamp(now() - timedelta(days=7)), "id": user["id"]},
        ).fetchone()
        result["verification"] = dict(verification) if verification else {"status": "unverified"}
    return result
