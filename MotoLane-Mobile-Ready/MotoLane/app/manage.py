import argparse
from contextlib import closing
from getpass import getpass

from .db import connect, create_account, initialize, seed_demo, transaction
from .settings import Settings
from .schemas import NewAccount


def main():
    parser = argparse.ArgumentParser(description="Manage MotoLane's local database")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("seed-demo")
    admin = sub.add_parser("create-admin")
    admin.add_argument("email")
    admin.add_argument("--name", default="Platform Admin")
    args = parser.parse_args()
    path = Settings.from_env().database
    if args.command == "seed-demo":
        seed_demo(path)
        print("Demo accounts and listings created. See README.md for sign-in details.")
        return
    password = getpass("Admin password: ")
    if password != getpass("Repeat password: "):
        raise SystemExit("Passwords must match.")
    form = NewAccount(name=args.name, email=args.email, password=password)
    initialize(path)
    with closing(connect(path)) as db, transaction(db):
        if db.execute("SELECT 1 FROM users WHERE email=?", (form.email,)).fetchone():
            raise SystemExit("That email is already registered.")
        create_account(db, form.name, form.email, form.password, "admin")
    print(f"Admin created for {form.email}.")


if __name__ == "__main__":
    main()
