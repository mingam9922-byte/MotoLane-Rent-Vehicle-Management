import io
import unittest
from datetime import timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

from app.db import now, stamp
from app.main import create_app
from app.settings import Settings
from tests import test_rentals


class SupportTests(test_rentals.RentalTests):
    """Reuses the rental fixtures to cover complaints, disputes, photos, maintenance and analytics."""

    def returned_booking(self, damage=20000):
        booking = self.reserve()
        moment = self.start + timedelta(minutes=5)
        self.collect(booking, moment)
        with patch("app.bookings.now", return_value=self.end):
            self.request("POST", f"/staff/bookings/{booking['id']}/return", self.shop,
                         json={"damage_amount": damage, "damage_note": "Cracked mirror"})
        return booking["id"]

    def png(self, size=(60, 40)):
        out = io.BytesIO()
        Image.new("RGB", size, "teal").save(out, "PNG")
        return out.getvalue()

    def test_damage_dispute_refund_is_capped_and_audited(self):
        ride = self.returned_booking()
        before = self.balance()
        ticket = {"kind": "damage_dispute", "booking_id": ride, "subject": "Mirror was already cracked",
                  "message": "The mirror was cracked at pickup, please check the photos."}
        opened = self.request("POST", "/tickets", self.rider, 201, json=ticket).json()["id"]
        self.request("POST", "/tickets", self.rider, 409, json=ticket)
        decision = {"status": "resolved", "response": "Photos confirm it.", "refund": 20001}
        self.request("POST", f"/staff/tickets/{opened}/decision", self.shop, 422, json=decision)
        decision["refund"] = 20000
        self.request("POST", f"/staff/tickets/{opened}/decision", self.shop, json=decision)
        self.request("POST", f"/staff/tickets/{opened}/decision", self.shop, 409, json=decision)
        self.assertEqual(self.balance(), before + 20000)
        actions = [row["action"] for row in self.request("GET", "/admin/audit", self.admin).json()]
        self.assertIn("ticket.resolved", actions)
        self.assertIn("booking.return", actions)
        self.request("GET", "/admin/audit", self.shop, 403)

    def test_dispute_needs_a_real_repair_charge_and_complaints_need_admin_for_refunds(self):
        ride = self.returned_booking(damage=0)
        self.request("POST", "/tickets", self.rider, 409, json={
            "kind": "damage_dispute", "booking_id": ride, "subject": "Nope", "message": "No charge exists"})
        made = self.request("POST", "/tickets", self.rider, 201, json={
            "kind": "complaint", "booking_id": ride, "subject": "Dirty seat", "message": "The seat was dirty."}).json()["id"]
        refund = {"status": "resolved", "response": "Sorry about that.", "refund": 1000}
        self.request("POST", f"/staff/tickets/{made}/decision", self.shop, 403, json=refund)
        self.request("POST", f"/staff/tickets/{made}/decision", self.admin, json=refund)
        self.assertEqual(len(self.request("GET", "/tickets", self.rider).json()["items"]), 1)

    def test_photos_are_validated_and_visible_to_the_rider(self):
        ride = self.returned_booking()
        path = f"/staff/bookings/{ride}/photos"
        files = lambda data, name="a.png": {"photo": (name, data, "image/png")}
        self.request("POST", path, self.shop, 422, data={"stage": "pickup"}, files=files(b"not an image"))
        self.request("POST", path, self.shop, 201, data={"stage": "pickup", "fuel": "half"}, files=files(self.png()))
        self.request("POST", path, self.shop, 201, data={"stage": "return", "fuel": "quarter"}, files=files(self.png()))
        mine = self.request("GET", f"/bookings/{ride}/photos", self.rider).json()
        self.assertEqual([p["stage"] for p in mine], ["pickup", "return"])
        shown = self.request("GET", f"/photos/{mine[0]['id']}", self.rider)
        self.assertEqual(shown.headers["content-type"], "image/jpeg")
        other = self.registered("other@motolane.test")
        self.request("GET", f"/photos/{mine[0]['id']}", other, 404)

    def test_maintenance_pauses_the_vehicle_until_done_and_feeds_analytics(self):
        item = self.request("POST", "/staff/maintenance", self.shop, 201,
                            json={"vehicle_id": 1, "issue": "Chain service"}).json()["id"]
        fleet = {v["id"]: v for v in self.request("GET", "/staff/vehicles", self.shop).json()}
        self.assertEqual(fleet[1]["available"], 0)
        self.request("PATCH", f"/staff/maintenance/{item}", self.shop, json={"status": "done", "cost": 45000})
        fleet = {v["id"]: v for v in self.request("GET", "/staff/vehicles", self.shop).json()}
        self.assertEqual(fleet[1]["available"], 1)
        stats = self.request("GET", "/admin/analytics", self.admin).json()
        self.assertEqual((stats["maintenance_cost"], stats["open_maintenance"], len(stats["daily"])), (45000, 0, 14))
        self.request("GET", "/admin/analytics", self.rider, 403)

    def with_gst(self, percent=18, refundable=False):
        client = TestClient(create_app(Settings(self.path, gst_percent=percent, gst_refundable=refundable)))
        client.__enter__()
        self.addCleanup(client.__exit__, None, None, None)
        self.client = client

    def test_gst_is_charged_with_the_rent_and_kept_on_cancellation(self):
        self.with_gst()
        start = self.balance()
        ride = self.reserve()
        self.assertEqual((ride["total"], ride["gst"]), (6900, 1242))
        self.assertEqual(self.balance(), start - 6900 - 1242 - 50000)
        self.request("POST", f"/bookings/{ride['id']}/cancel", self.rider)
        self.assertEqual(self.balance(), start - 1242)  # rent and advance back, GST retained
        stats = self.request("GET", "/admin/analytics", self.admin).json()
        self.assertEqual(stats["gst_collected"], 1242)

    def test_gst_refund_switch_returns_everything(self):
        self.with_gst(refundable=True)
        start = self.balance()
        ride = self.reserve()
        self.request("POST", f"/bookings/{ride['id']}/cancel", self.rider)
        self.assertEqual(self.balance(), start)

    def test_upcoming_booking_can_be_extended_and_pays_gst_on_the_extra_hour(self):
        self.with_gst()
        ride = self.reserve()
        before = self.balance()
        later = {"end_at": stamp(self.end + timedelta(hours=1))}
        done = self.request("POST", f"/bookings/{ride['id']}/extend", self.rider, json=later).json()
        self.assertEqual((done["total"], done["gst"]), (13800, 2484))
        self.assertEqual(self.balance(), before - 6900 - 1242)
        self.request("POST", f"/bookings/{ride['id']}/extend", self.rider, json=later)
        self.assertEqual(self.balance(), before - 6900 - 1242)

    def test_a_booked_vehicle_stops_counting_as_available(self):
        soon = now().replace(second=0) + timedelta(minutes=10)
        self.reserve(start=soon, end=soon + timedelta(minutes=30))
        later = now().replace(second=0) + timedelta(hours=5)
        self.reserve(start=later, end=later + timedelta(hours=1), vehicle=2)
        listing = {v["id"]: v for v in self.request("GET", "/vehicles").json()}
        self.assertEqual(listing[1]["slot_free"], 0)
        self.assertEqual((listing[2]["slot_free"], listing[2]["next_booking_at"]), (1, stamp(later)))
        self.assertEqual(listing[3]["slot_free"], 1)

    def test_admin_refund_penalty_waiver_and_shop_dashboard(self):
        ride = self.returned_booking()
        before = self.balance()
        refund = {"booking_id": ride, "amount": 5000, "reason": "Goodwill"}
        self.request("POST", "/admin/refunds", self.shop, 403, json=refund)
        self.request("POST", "/admin/refunds", self.admin, 422, json={**refund, "amount": 99999999})
        self.request("POST", "/admin/refunds", self.admin, 201, json=refund)
        self.assertEqual(self.balance(), before + 5000)
        listing = self.request("GET", "/admin/refunds", self.admin).json()
        self.assertEqual([m["amount"] for m in listing["manual"]], [5000])
        charge = {"amount": 15000, "reason": "Missing helmet"}
        made = self.request("POST", f"/staff/bookings/{ride}/penalties", self.shop, 201, json=charge).json()
        self.request("POST", f"/admin/penalties/{made['id']}/waive", self.shop, 403)
        self.request("POST", f"/admin/penalties/{made['id']}/waive", self.admin)
        self.request("POST", f"/admin/penalties/{made['id']}/waive", self.admin, 409)
        self.request("POST", f"/penalties/{made['id']}/pay", self.rider)
        mine = {p["id"]: p["status"] for p in self.request("GET", "/penalties", self.rider).json()}
        self.assertEqual(mine[made["id"]], "waived")
        board = self.request("GET", "/staff/dashboard", self.shop).json()
        self.assertEqual((board["fleet"]["total"], board["earn_total"]), (10, 6900))
        self.assertEqual(self.request("GET", "/staff/dashboard", self.admin).json()["fleet"]["total"], 10)
        self.request("GET", "/staff/dashboard", self.rider, 403)


for _name in [n for n in vars(test_rentals.RentalTests) if n.startswith("test_")]:
    setattr(SupportTests, _name, None)  # inherit the fixtures only, not the rental tests themselves


if __name__ == "__main__":
    unittest.main()
