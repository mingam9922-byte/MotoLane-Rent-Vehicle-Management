PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('customer', 'shopkeeper', 'admin')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS vehicles (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    registration TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('bike', 'scooter')),
    location TEXT NOT NULL,
    transmission TEXT NOT NULL,
    fuel TEXT NOT NULL,
    rate INTEGER NOT NULL CHECK (rate >= 100),
    photo TEXT NOT NULL,
    available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1))
);
CREATE TABLE IF NOT EXISTS challenges (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    token TEXT NOT NULL,
    phrase TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS verifications (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    licence_hint TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
    phrase TEXT,
    licence_image BLOB,
    video BLOB,
    video_type TEXT,
    submitted_at TEXT NOT NULL,
    reviewed_at TEXT,
    reviewed_by INTEGER REFERENCES users(id),
    notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES users(id),
    vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL CHECK (end_at > start_at),
    rate INTEGER NOT NULL CHECK (rate >= 100),
    total INTEGER NOT NULL CHECK (total > 0),
    status TEXT NOT NULL CHECK (status IN ('confirmed', 'active', 'completed', 'cancelled')),
    pickup_code TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    picked_up_at TEXT,
    returned_at TEXT,
    payment_method TEXT NOT NULL DEFAULT 'wallet' CHECK (payment_method IN ('wallet', 'account')),
    deposit INTEGER NOT NULL DEFAULT 0,
    gst INTEGER NOT NULL DEFAULT 0,
    deposit_returned INTEGER NOT NULL DEFAULT 0,
    damage_charge INTEGER NOT NULL DEFAULT 0,
    damage_note TEXT NOT NULL DEFAULT '',
    otp_code TEXT,
    otp_expires_at TEXT,
    otp_attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS bookings_vehicle_slot ON bookings(vehicle_id, status, start_at, end_at);
CREATE INDEX IF NOT EXISTS bookings_customer ON bookings(customer_id, id);
CREATE TABLE IF NOT EXISTS penalties (
    id INTEGER PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES bookings(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'waived')),
    created_at TEXT NOT NULL,
    paid_at TEXT
);
CREATE TABLE IF NOT EXISTS ledger (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('topup', 'rental', 'extension', 'refund', 'penalty', 'deposit', 'deposit_refund', 'gst', 'gst_refund')),
    amount INTEGER NOT NULL CHECK (amount != 0),
    reference TEXT NOT NULL UNIQUE,
    booking_id INTEGER REFERENCES bookings(id),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_customer ON ledger(user_id, id);
CREATE TABLE IF NOT EXISTS topups (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL CHECK (amount >= 100),
    provider TEXT NOT NULL CHECK (provider IN ('demo', 'razorpay')),
    provider_order TEXT UNIQUE,
    provider_payment TEXT UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'paid')),
    created_at TEXT NOT NULL,
    paid_at TEXT
);

CREATE TABLE IF NOT EXISTS bank_accounts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    bank TEXT NOT NULL,
    last4 TEXT NOT NULL,
    opening_balance INTEGER NOT NULL CHECK (opening_balance >= 0),
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_ledger (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('rental', 'extension', 'refund', 'penalty', 'deposit', 'deposit_refund', 'gst', 'gst_refund')),
    amount INTEGER NOT NULL CHECK (amount != 0),
    reference TEXT NOT NULL UNIQUE,
    booking_id INTEGER REFERENCES bookings(id),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS account_ledger_customer ON account_ledger(user_id, id);
CREATE TABLE IF NOT EXISTS holds (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS prebookings (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES users(id),
    model TEXT NOT NULL,
    kind TEXT NOT NULL,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL CHECK (end_at > start_at),
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'converted', 'cancelled')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES users(id),
    booking_id INTEGER REFERENCES bookings(id),
    kind TEXT NOT NULL CHECK (kind IN ('complaint', 'damage_dispute', 'fuel_claim')),
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'rejected')),
    response TEXT NOT NULL DEFAULT '',
    refund INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS tickets_customer ON tickets(customer_id, id);
CREATE TABLE IF NOT EXISTS booking_photos (
    id INTEGER PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES bookings(id),
    stage TEXT NOT NULL CHECK (stage IN ('pickup', 'return')),
    fuel TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    image BLOB NOT NULL,
    mime TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_booking ON booking_photos(booking_id, id);
CREATE TABLE IF NOT EXISTS maintenance (
    id INTEGER PRIMARY KEY,
    vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
    issue TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
    cost INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY,
    actor_id INTEGER REFERENCES users(id),
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS manual_refunds (
    id INTEGER PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES bookings(id),
    customer_id INTEGER NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    reason TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
);
