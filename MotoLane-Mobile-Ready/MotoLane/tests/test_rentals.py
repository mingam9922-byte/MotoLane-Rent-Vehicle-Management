import hashlib
import hmac
import io
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from app.db import DEMO_PASSWORD, now, seed_demo, stamp
from app.main import create_app
from app.settings import Settings


class RentalTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "test.db"
        seed_demo(self.path)
        self.client = TestClient(create_app(Settings(self.path, gst_percent=0)))
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.rider = self.login("rider@motolane.test")
        self.shop = self.login("shop@motolane.test")
        self.admin = self.login("admin@motolane.test")
        self.start = now().replace(second=0) + timedelta(hours=2)
        self.end = self.start + timedelta(hours=1)

    def login(self, email, password=DEMO_PASSWORD):
        response = self.client.post("/api/auth/login", json={"email": email, "password": password})
        self.assertEqual(response.status_code, 200, response.text)
        return {"Authorization": f"Bearer {response.json()['token']}"}

    def request(self, method, path, user=None, expected=200, **kwargs):
        response = self.client.request(method, f"/api{path}", headers=user or {}, **kwargs)
        self.assertEqual(response.status_code, expected, response.text)
        return response

    def slot(self, start=None, end=None):
        return {"start_at": stamp(start or self.start), "end_at": stamp(end or self.end)}

    def reserve(self, expected=201, start=None, end=None, vehicle=1, user=None):
        return self.request(
            "POST", "/bookings", user or self.rider, expected,
            json={"vehicle_id": vehicle, **self.slot(start, end)},
        ).json()

    def balance(self):
        return self.request("GET", "/wallet", self.rider).json()["balance"]

    def registered(self, email="new@motolane.test"):
        data = {"name": "New User", "email": email, "password": DEMO_PASSWORD}
        token = self.request("POST", "/auth/register", expected=201, json=data).json()["token"]
        return {"Authorization": f"Bearer {token}"}

    def account(self):
        return self.request("GET", "/wallet", self.rider).json()["account"]

    def collect(self, booking, now_value):
        """Run the two-step pickup: QR scan sends an OTP, then the shop types it in."""
        pickup = {"code": f"MotoLane:{booking['pickup_code']}"}
        with patch("app.bookings.now", return_value=now_value):
            step = self.request("POST", "/staff/pickup", self.shop, json=pickup).json()
            self.assertTrue(step["otp_required"])
            mine = next(b for b in self.request("GET", "/bookings", self.rider).json() if b["id"] == booking["id"])
            otp = mine["pickup_otp"]
            self.assertRegex(otp, r"^[0-9]{6}$")
            shop_view = self.request("GET", "/staff/bookings", self.shop).json()[0]
            self.assertNotIn("pickup_otp", shop_view and {k: v for k, v in shop_view.items() if v})
            return self.request("POST", "/staff/pickup/confirm", self.shop,
                                json={"booking_id": booking["id"], "otp": otp}).json()

    def test_reservation_availability_and_refund(self):
        self.assertEqual(len(self.request("GET", "/vehicles").json()), 10)
        listed = self.request("GET", "/vehicles", params=self.slot()).json()
        self.assertEqual(len(listed), 10)
        self.assertTrue(all(v["slot_free"] for v in listed))
        booked = self.reserve()
        self.assertEqual((booked["total"], booked["deposit"]), (6900, 50000))
        self.assertEqual(self.balance(), 443100)
        self.reserve(expected=409)
        flags = {v["id"]: v["slot_free"] for v in self.request("GET", "/vehicles", params=self.slot()).json()}
        self.assertEqual((flags[1], flags[2]), (0, 1))
        adjacent = self.reserve(start=self.end, end=self.end + timedelta(hours=1))
        self.assertEqual(adjacent["total"], 6900)
        booking_id = booked["id"]
        self.request("POST", f"/bookings/{booking_id}/cancel", self.rider)
        self.request("POST", f"/bookings/{booking_id}/cancel", self.rider)
        self.assertEqual(self.balance(), 443100)
        self.request("POST", f"/staff/bookings/{adjacent['id']}/cancel", self.shop)
        self.assertEqual(self.balance(), 500000)

    def test_parallel_reservations_and_failed_debit_are_atomic(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda _: self.client.post(
                "/api/bookings", headers=self.rider, json={"vehicle_id": 1, **self.slot()},
            ), range(2)))
        self.assertEqual(sorted(r.status_code for r in responses), [201, 409])
        self.reserve(expected=409, vehicle=2, end=self.start + timedelta(days=7))
        bookings = self.request("GET", "/bookings", self.rider).json()
        self.assertEqual(len(bookings), 1)
        self.assertEqual(self.balance(), 443100)

    def test_pickup_otp_extension_return_deposit_and_penalties(self):
        booking = self.reserve()
        ride = booking["id"]
        qr = self.request("GET", f"/bookings/{ride}/pickup-qr", self.rider)
        self.assertTrue(qr.content.startswith(b"\x89PNG"))
        self.assertNotIn("pickup_code", self.request("GET", "/staff/bookings", self.shop).json()[0])
        self.request("GET", f"/bookings/{ride}/pickup-qr", self.registered(), 404)
        data = {"name": "Second Shop", "email": "other-shop@motolane.test", "password": DEMO_PASSWORD}
        self.request("POST", "/admin/shopkeepers", self.admin, 201, json=data)
        other_shop = self.login(data["email"])
        pickup = {"code": f"MotoLane:{booking['pickup_code']}"}
        self.request("POST", "/staff/pickup", self.shop, 409, json=pickup)
        self.request("POST", "/staff/pickup", other_shop, 404, json=pickup)
        extension = {"end_at": stamp(self.end + timedelta(hours=1))}
        moment = self.start + timedelta(minutes=10)
        with patch("app.bookings.now", return_value=moment):
            self.request("POST", "/staff/pickup", self.shop, json=pickup)
            confirm = {"booking_id": ride, "otp": "000000"}
            mine = self.request("GET", "/bookings", self.rider).json()[0]
            if mine["pickup_otp"] == "000000":
                confirm["otp"] = "000001"
            self.request("POST", "/staff/pickup/confirm", self.shop, 400, json=confirm)
        active = self.collect(booking, moment)
        self.assertEqual(active["status"], "active")
        with patch("app.bookings.now", return_value=moment):
            again = self.request("POST", "/staff/pickup", self.shop, json=pickup).json()
            self.assertFalse(again["otp_required"])
            extended = self.request("POST", f"/bookings/{ride}/extend", self.rider, json=extension).json()
            self.request("POST", f"/bookings/{ride}/extend", self.rider, json=extension)
            self.assertEqual(extended["total"], 13800)
        damage = {"damage_amount": 20000, "damage_note": "Cracked mirror"}
        with patch("app.bookings.now", return_value=self.end + timedelta(hours=1, minutes=3)):
            done = self.request("POST", f"/staff/bookings/{ride}/return", self.shop, json=damage).json()
            self.request("POST", f"/staff/bookings/{ride}/return", self.shop)
        self.assertEqual((done["damage_charge"], done["deposit_returned"]), (20000, 30000))
        penalty = self.request("GET", "/penalties", self.rider).json()
        self.assertEqual([(p["reason"], p["amount"]) for p in penalty], [("Late return", 6900)])
        charge = {"amount": 15000, "reason": "Missing helmet"}
        self.request("POST", f"/staff/bookings/{ride}/penalties", self.shop, 201, json=charge)
        self.request("POST", f"/penalties/{penalty[0]['id']}/pay", self.rider)
        self.request("POST", f"/penalties/{penalty[0]['id']}/pay", self.rider)
        self.assertEqual(self.balance(), 459300)

    def test_wrong_otp_attempts_are_limited(self):
        booking = self.reserve()
        moment = self.start + timedelta(minutes=1)
        with patch("app.bookings.now", return_value=moment):
            self.request("POST", "/staff/pickup", self.shop, json={"code": booking["pickup_code"]})
            otp = self.request("GET", "/bookings", self.rider).json()[0]["pickup_otp"]
            wrong = "111111" if otp != "111111" else "222222"
            for _ in range(5):
                self.request("POST", "/staff/pickup/confirm", self.shop, 400,
                             json={"booking_id": booking["id"], "otp": wrong})
            self.request("POST", "/staff/pickup/confirm", self.shop, 429,
                         json={"booking_id": booking["id"], "otp": otp})

    def test_extension_conflict_preserves_balance(self):
        booking = self.reserve()
        self.reserve(start=self.end, end=self.end + timedelta(hours=1))
        moment = self.start + timedelta(minutes=3)
        self.collect(booking, moment)
        with patch("app.bookings.now", return_value=moment):
            self.request("POST", f"/bookings/{booking['id']}/extend", self.rider, 409,
                         json={"end_at": stamp(self.end + timedelta(minutes=20))})
        self.assertEqual(self.balance(), 386200)

    def test_account_payment_never_touches_wallet(self):
        before = self.account()["balance"]
        booked = self.request("POST", "/bookings", self.rider, 201, json={
            "vehicle_id": 1, "payment_method": "account", **self.slot()}).json()
        self.assertEqual(self.balance(), 500000)
        self.assertEqual(self.account()["balance"], before - 56900)
        self.request("POST", f"/bookings/{booked['id']}/cancel", self.rider)
        self.assertEqual(self.balance(), 500000)
        self.assertEqual(self.account()["balance"], before)
        fresh = self.registered("acct@motolane.test")
        self.assertIsNone(self.request("GET", "/wallet", fresh).json()["account"])
        link = {"bank": "HDFC Bank", "last4": "1234"}
        self.request("POST", "/bank-account", fresh, 201, json=link)
        self.request("POST", "/bank-account", fresh, 409, json=link)

    def add_unit(self, model="Honda Activa 6G", registration="MP04-SC-9001"):
        """The demo fleet has one unit per model; give a model a second unit for tests that need two."""
        import sqlite3
        db = sqlite3.connect(self.path)
        db.execute(
            """INSERT INTO vehicles(owner_id,name,registration,kind,location,transmission,fuel,rate,photo)
               SELECT owner_id,name,?,kind,location,transmission,fuel,rate,photo FROM vehicles WHERE name=? LIMIT 1""",
            (registration, model),
        )
        db.commit()
        db.close()

    def test_hold_blocks_other_riders_and_prebooking_flow(self):
        self.add_unit()
        other = self.registered("rival@motolane.test")
        slot = {**self.slot(), "model": "Honda Activa 6G"}
        first = self.request("POST", "/holds", self.rider, 201, json=slot).json()
        second = self.request("POST", "/holds", other, 201, json=slot).json()
        self.assertNotEqual(first["vehicle_id"], second["vehicle_id"])
        self.request("POST", "/holds", self.rider, 201, json=slot)
        third = self.registered("third@motolane.test")
        self.request("POST", "/holds", third, 409, json=slot)
        self.request("POST", "/prebookings", third, 201, json=slot)
        mine = self.request("POST", "/prebookings", third, 201, json=slot).json()
        listed = self.request("GET", "/prebookings", third).json()
        self.assertEqual([(p["id"], p["status"]) for p in listed], [(mine["id"], "waiting")])
        self.request("POST", "/prebookings", third, 409, json={**slot, "model": "Bajaj Pulsar 150"})
        self.request("POST", f"/prebookings/{mine['id']}/cancel", third)
        self.assertEqual(self.request("GET", "/prebookings", third).json()[0]["status"], "cancelled")

    def test_identity_review_and_role_separation(self):
        user = self.registered()
        self.reserve(expected=403, user=user)
        self.request("GET", "/admin/users", self.shop, 403)
        self.request("GET", "/staff/bookings", user, 403)
        challenge = self.request("POST", "/verification/challenge", user).json()
        test_image = io.BytesIO()
        Image.new("RGB", (100, 100)).save(test_image, "PNG")
        # This fixture checks request handling. Reviewers assess actual camera footage.
        files = {"licence": ("sample.png", test_image.getvalue(), "image/png"),
                 "face": ("sample.webm", b"\x1a\x45\xdf\xa3" + b"\x00" * 1100, "video/webm")}
        data = {"licence_number": "DEMO123456", "consent": "true", "challenge_token": challenge["token"]}
        self.request("POST", "/verification", user, 201, files=files, data=data)
        account = self.request("GET", "/me", user).json()
        self.assertEqual(account["verification"]["licence_hint"], "3456")
        artifact = f"/admin/verifications/{account['id']}"
        self.request("GET", f"{artifact}/licence", self.shop, 403)
        photo = self.request("GET", f"{artifact}/licence", self.admin)
        self.assertEqual(photo.headers["Cache-Control"], "no-store")
        self.request("POST", f"{artifact}/review", self.admin, json={"decision": "approved"})
        self.request("GET", f"{artifact}/face", self.admin, 404)
        self.assertEqual(self.request("GET", "/me", user).json()["verification"]["status"], "approved")

    def test_idempotent_demo_topup_and_disabled_account(self):
        request = {**self.rider, "Idempotency-Key": str(uuid4())}
        for _ in range(2):
            self.request("POST", "/wallet/topups", request, 201, json={"amount": 20000})
        self.assertEqual(self.balance(), 520000)
        self.request("POST", "/wallet/topups", request, 409, json={"amount": 10000})
        self.reserve()
        account_id = self.request("GET", "/me", self.rider).json()["id"]
        self.request("PATCH", f"/admin/users/{account_id}", self.admin, 409, json={"enabled": False})
        user = self.registered()
        other_id = self.request("GET", "/me", user).json()["id"]
        self.request("PATCH", f"/admin/users/{other_id}", self.admin, json={"enabled": False})
        self.request("GET", "/me", user, 401)

    def test_razorpay_signature_capture_and_webhook_reconciliation(self):
        settings = Settings(self.path, "razorpay", "rzp_test_sample", "test-secret", "webhook-secret")
        order_id, pay_id = "order_abc123xyz", "pay_abc123xyz"
        payment = {"id": pay_id, "order_id": order_id, "amount": 25000, "currency": "INR", "status": "captured"}
        with TestClient(create_app(settings)) as client, patch("app.payments.gateway_call") as gateway:
            gateway.return_value = {"id": order_id}
            created = client.post("/api/wallet/topups",
                                  headers={**self.rider, "Idempotency-Key": str(uuid4())}, json={"amount": 25000})
            self.assertEqual(created.status_code, 201, created.text)
            self.assertEqual(created.json()["status"], "pending")
            path = f"/api/wallet/topups/{created.json()['id']}/confirm"
            form = {"razorpay_order_id": order_id, "razorpay_payment_id": pay_id, "razorpay_signature": "0" * 64}
            self.assertEqual(client.post(path, headers=self.rider, json=form).status_code, 400)
            form["razorpay_signature"] = hmac.new(
                b"test-secret", f"{order_id}|{pay_id}".encode(), hashlib.sha256,
            ).hexdigest()
            gateway.return_value = {**payment, "amount": 1}
            self.assertEqual(client.post(path, headers=self.rider, json=form).status_code, 409)
            event = json.dumps({"event": "payment.captured", "payload": {"payment": {"entity": payment}}}).encode()
            webhook = hmac.new(b"webhook-secret", event, hashlib.sha256).hexdigest()
            for _ in range(2):
                response = client.post("/api/payments/razorpay/webhook", content=event,
                                       headers={"X-Razorpay-Signature": webhook})
                self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(client.post(path, headers=self.rider, json=form).status_code, 200)
        self.assertEqual(self.balance(), 525000)


if __name__ == "__main__":
    unittest.main()
