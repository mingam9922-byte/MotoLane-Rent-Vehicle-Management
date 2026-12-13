from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]
Email = Annotated[str, StringConstraints(
    strip_whitespace=True, to_lower=True, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$"
)]
Password = Annotated[str, StringConstraints(min_length=10, max_length=128)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]


class Login(Input):
    email: Email
    password: Annotated[str, StringConstraints(min_length=1, max_length=128)]


class NewAccount(Input):
    name: Name
    email: Email
    password: Password


class Enabled(Input):
    enabled: bool


class Slot(Input):
    start_at: datetime
    end_at: datetime


PayMethod = Literal["wallet", "account"]


class BookingInput(Slot):
    vehicle_id: int = Field(gt=0)
    expected_rate: int | None = Field(default=None, ge=100)
    payment_method: PayMethod = "wallet"
    hold_id: int | None = Field(default=None, gt=0)


class HoldInput(Slot):
    model: Name


class PrebookInput(Slot):
    model: Name


class PayInput(Input):
    method: PayMethod = "wallet"


class ReturnInput(Input):
    damage_amount: int = Field(default=0, ge=0, le=1000000)
    damage_note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""


class BankAccountInput(Input):
    bank: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=40)]
    last4: Annotated[str, StringConstraints(pattern=r"^[0-9]{4}$")]


class Extension(Input):
    end_at: datetime


class VehicleInput(Input):
    name: Name
    registration: Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True,
                                                    pattern=r"^[A-Za-z0-9 -]{3,25}$")]
    kind: Literal["bike", "scooter"]
    location: Name
    transmission: Literal["Automatic", "Manual"]
    fuel: Literal["Petrol", "Electric"]
    rate: int = Field(ge=100, le=500000)
    photo: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{2,30}$")] | None = None
    available: bool = True


class TopUp(Input):
    amount: int = Field(ge=100, le=500000)


class RazorpayConfirmation(Input):
    razorpay_order_id: Annotated[str, StringConstraints(pattern=r"^order_[A-Za-z0-9]{6,32}$")]
    razorpay_payment_id: Annotated[str, StringConstraints(pattern=r"^pay_[A-Za-z0-9]{6,32}$")]
    razorpay_signature: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class Review(Input):
    decision: Literal["approved", "rejected"]
    notes: Note = ""


class PenaltyInput(Input):
    amount: int = Field(ge=100, le=1000000)
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=200)]


class Pickup(Input):
    code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=16, max_length=70)]


class PickupConfirm(Input):
    booking_id: int = Field(gt=0)
    otp: Annotated[str, StringConstraints(pattern=r"^[0-9]{6}$")]
