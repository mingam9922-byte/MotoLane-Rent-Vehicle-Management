import hashlib
import os
import secrets
import sqlite3
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DEMO_PASSWORD = "RideDemo123!"


def now():
    return datetime.now(UTC).replace(microsecond=0)


def stamp(value):
    return value.astimezone(UTC).isoformat(timespec="seconds")


def audit(db, user, action, detail=""):
    """Append one line to the audit trail. Call inside the caller's transaction."""
    db.execute(
        "INSERT INTO audit_log(actor_id,actor,action,detail,created_at) VALUES(?,?,?,?,?)",
        (user["id"], f"{user['name']} ({user['role']})", action, detail[:300], stamp(now())),
    )


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    result = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1)
    return f"{salt}:{result.hex()}"


def connect(path):
    db = sqlite3.connect(path, timeout=10, check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    db.execute("PRAGMA secure_delete = ON")
    return db


@contextmanager
def transaction(db):
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def initialize(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        descriptor = os.open(path, os.O_CREAT | os.O_WRONLY, 0o600)
        os.close(descriptor)
    with closing(connect(path)) as db:
        db.executescript((ROOT / "schema.sql").read_text(encoding="utf-8"))


def create_account(db, name, email, password, role):
    return db.execute(
        "INSERT INTO users(name,email,password_hash,role,created_at) VALUES(?,?,?,?,?)",
        (name, email.lower(), password_hash(password), role, stamp(now())),
    ).lastrowid


def seed_demo(path):
    initialize(path)
    with closing(connect(path)) as db, transaction(db):
        if db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            raise SystemExit("Demo seeding needs an empty database. Set RIDE_DB to a separate file.")
        admin = create_account(db, "Demo Admin", "admin@motolane.test", DEMO_PASSWORD, "admin")
        shop = create_account(db, "Arjun Rentals", "shop@motolane.test", DEMO_PASSWORD, "shopkeeper")
        customer = create_account(db, "Demo Rider", "rider@motolane.test", DEMO_PASSWORD, "customer")
        current = stamp(now())
        db.execute(
            """INSERT INTO verifications(user_id,licence_hint,status,submitted_at,reviewed_at,reviewed_by)
               VALUES(?,?,'approved',?,?,?)""",
            (customer, "0421", current, current, admin),
        )
        db.execute(
            "INSERT INTO ledger(user_id,kind,amount,reference,created_at) VALUES(?,'topup',500000,'demo-seed',?)",
            (customer, current),
        )
        db.execute(
            "INSERT INTO bank_accounts(user_id,bank,last4,opening_balance,created_at) VALUES(?,?,?,?,?)",
            (customer, "State Bank of India", "4821", 2_000_000, current),
        )
        db.executemany(
            """INSERT INTO vehicles(owner_id,name,registration,kind,location,transmission,fuel,rate,photo)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            [
                (shop, "Honda Activa 6G", "MP04-SC-1001", "scooter", "MP Nagar, Bhopal", "Automatic", "Petrol", 6900, "activa"),
                (shop, "Bajaj Pulsar 150", "MP04-BK-2001", "bike", "New Market, Bhopal", "Manual", "Petrol", 8900, "pulsar"),
                (shop, "Royal Enfield Hunter 350", "MP04-BK-2002", "bike", "MP Nagar, Bhopal", "Manual", "Petrol", 11900, "hunter"),
                (shop, "Hero Splendor Plus", "MP04-BK-2003", "bike", "Arera Colony, Bhopal", "Manual", "Petrol", 5900, "splendor"),
                (shop, "Honda Shine 125", "MP04-BK-2004", "bike", "New Market, Bhopal", "Manual", "Petrol", 6900, "shine"),
                (shop, "TVS Raider 125", "MP04-BK-2005", "bike", "Kolar Road, Bhopal", "Manual", "Petrol", 7900, "raider"),
                (shop, "Yamaha FZ-S FI", "MP04-BK-2006", "bike", "Shahpura, Bhopal", "Manual", "Petrol", 9900, "fzs"),
                (shop, "TVS Jupiter 110", "MP04-SC-1002", "scooter", "Arera Colony, Bhopal", "Automatic", "Petrol", 6500, "jupiter"),
                (shop, "Suzuki Access 125", "MP04-SC-1003", "scooter", "Kolar Road, Bhopal", "Automatic", "Petrol", 7500, "access"),
                (shop, "TVS NTorq 125", "MP04-SC-1004", "scooter", "Shahpura, Bhopal", "Automatic", "Petrol", 8500, "ntorq"),
            ],
        )
