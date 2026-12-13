# MotoLane · Rent Vehicle Management System

MotoLane is a full-stack FastAPI and SQLite project for booking bikes and scooters by the hour. FastAPI serves a responsive HTML, CSS and JavaScript frontend, plus the JSON API. It runs locally with one terminal and needs no Node.js build step.

## Run on Windows

**Easy Windows setup:** Double-click `SETUP.bat` once. It creates the virtual environment, installs packages, and seeds demo data if no database exists. Then double-click `RUN.bat` whenever you want to start the website. Keep the RUN window open while using the app; press Ctrl+C in that window to stop it.

Extract the ZIP and open the `MotoLane` folder. Use Python 3.11 or later.

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m app.manage seed-demo
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

Open [MotoLane](http://127.0.0.1:8000) in your browser. The [API documentation](http://127.0.0.1:8000/docs) is served by the same process. Run `seed-demo` once per empty database. Later, run only the Uvicorn command to start the app.

## Run on Linux or macOS

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m app.manage seed-demo
.venv/bin/python -m uvicorn app.main:app --reload
```

## New in this version

| Area | What was added |
| --- | --- |
| Customer | **Help** page: complaints, damage disputes and fuel claims with replies and wallet refunds. Vehicle **Details** dialog. Condition **Photos** and **Report a problem** on bookings. |
| Shopkeeper | Pickup and return **photos** (with fuel level and notes) opened right after handover and return. **Maintenance** log (an open issue pauses the vehicle until marked done). **Support** inbox for disputes on your bookings. Fuel policy shown to riders. |
| Admin | **Dashboard** (revenue, advances held, penalties, repairs, 14-day chart, top models, to-do counts), **Maintenance** and **Support** across all shops, and an **Audit log** of returns, refunds, penalties, reviews and account changes. |
| Look | Frosted-glass surfaces, glossy buttons with a hover shine, aurora backdrop. The whole look lives in the last block of `styles.css`. |

Refund limits: a damage dispute can refund up to the repair deduction, a fuel claim up to ₹500, and a general complaint (admin only) up to the booking rent. Refunds go to the rider's wallet and are written to the audit log. Photos are resized to JPEG in the browser, capped at 1 MB, and only the booking's rider, its shop and admins can open them.

### Still not connected (needs an outside service or account)

Automatic face matching and liveness, government licence and Aadhaar lookups, email OTP, Google sign-in, real bank debit and refund, a real SMS provider, and a Razorpay transaction against your own account. The identity review stays manual. See "Notes on the demo".

## GST, refunds and extensions

- **GST** is added on the rent only (default **18%**, change it with `RIDE_GST_PERCENT`). The refundable advance carries no GST. Riders see rent, GST, advance and total before paying, and again on the advance pop-up.
- **Cancellation** returns the rent and the advance to the account that paid. GST is **kept** by default. Set `RIDE_GST_REFUNDABLE=1` to refund it as well. Please confirm this policy with your accountant. GST is a tax you owe the government, and many businesses have to refund it, or issue a credit note, when a booking is cancelled.
- **Extending** works on an upcoming booking and on a ride that is already out. The rider sees the extra rent and GST first (quick +1, +2, +4 and +8 hour buttons). It is charged to the same wallet or account.
- **Availability** now counts upcoming bookings. With no time chosen, a model shows free only if a unit is free for the next hour, and each card says when the next booking starts.
- **Admin** can issue a refund to any rider's wallet (**Refunds**), waive a pending penalty (**Penalties**), and sees GST collected and refunds paid on the **Payments** and **Dashboard** pages. Shopkeepers have their own **Dashboard**.

> The schema changed (GST, waived penalties, refunds). Delete the `data/` folder and run `seed-demo` again before starting.

## Demo accounts

Use the shortcut buttons under **Sign in**, or log in with the email below and the shared password `RideDemo123!`.

| Portal | Email | Starting state |
| --- | --- | --- |
| Customer | `rider@motolane.test` | Approved for rentals, ₹5,000 wallet funds, and a linked demo bank account (SBI ••4821, ₹20,000) |
| Shopkeeper | `shop@motolane.test` | Ten sample vehicles in Bhopal: 6 bikes and 4 scooters |
| Admin | `admin@motolane.test` | Access to every portal’s administrative records |

The ten bike and scooter photos live in `app/static/img/` (`activa`, `pulsar`, `hunter`, `splendor`, `shine`, `raider`, `fzs`, `jupiter`, `access`, `ntorq`, all `.webp`). Seven of them were cut from a screenshot, so they are lower resolution. Drop a sharper picture with the same file name (832 × 566 works well) to replace any of them. Each portal uses a separate signed-in session. For a side-by-side demonstration, open private windows or separate browser profiles.

## Demo walkthrough

1. **Customer** — Sign in as the demo rider. Pick a slot, then **Book now**. The app holds one unit for five minutes, asks where to pay from (**wallet** or **linked bank account**, only the chosen one is charged), and shows the **refundable advance** popup (₹500 for scooters, ₹1,000 for bikes) before the final payment. If every unit of a model is taken for the chosen slot, the card shows **Pre-book** instead. Pre-bookings turn **Ready** under **My bookings** when a unit frees up.
2. **Shopkeeper** — Open **Bookings → Scan pickup QR** at or after the scheduled pickup time. Scan the QR, upload a screenshot, or paste the fallback code. The rider then gets a one-time **OTP** (in the demo it appears on the rider's **My bookings** screen). Type the OTP the rider reads out to hand over the vehicle and mark the booking **Active**. Five wrong OTPs lock that code. Under **My fleet**, add or edit a vehicle and pause or enable new bookings.
3. **Customer** — From the active booking, extend the return time if the vehicle is free. The same wallet or account pays any extra charge. To test cancellation, make another booking and cancel before pickup. The rent and the advance go back to the account that paid.
4. **Shopkeeper** — Record the return. Enter a repair cost if the vehicle is damaged. It is deducted from the advance and the rest is returned to the rider. A late return creates a penalty. Add a manual charge from a booking as needed. The rider can see and pay penalties from the wallet or the linked account.
5. **Admin** — Use **Accounts** to create shopkeeper accounts or change account access. Review vehicle listings, bookings, payment orders, wallet activity and penalties from the navigation.
6. **Identity review** — Register a fresh customer. On the **Verification** page, enter a sample licence number, upload a sample image, and record a short webcam clip while saying the displayed digits. The admin can play the clip and view the document from **Verifications**, then approve or reject. The review is manual. The app does not perform government database lookups, automated face matching, or automated liveness detection.

## Time, pricing, and cancellations

- The UI uses Indian Standard Time. The database stores UTC. The API accepts timestamps with a time-zone offset.
- Each started hour is charged at the rate shown at booking. Rentals can run for up to seven days. Adjacent reservations are allowed. Overlapping slots are rejected, and a vehicle with an overdue active rental cannot be booked again until the current rental is returned or extended.
- Pickup starts at the scheduled time. A rider can cancel beforehand. A shopkeeper or admin can cancel an uncollected booking and issue a full wallet credit. The system records extensions, refunds and penalty payments separately in the wallet ledger.
- Each late started hour costs the rental’s existing hourly rate. Staff can add other charges to picked-up rentals.
- The licence image and face clip are accessible to administrators while review is pending. Review clears the media from the application records. Evidence older than seven days becomes inaccessible and is cleared at startup or the next review-queue or challenge cleanup. Use sample documents for local demonstrations. Camera features require a browser with permission on localhost or HTTPS.

## Optional Razorpay test checkout

The default `demo` mode credits simulated wallet funds locally. Razorpay **test** mode opens hosted checkout for wallet top-ups. Rental charges, extensions, penalties and cancellation credits still use the project’s wallet. Bank or card refunds and real-money checkout are outside this implementation.

Set test credentials in the same terminal before starting Uvicorn. For PowerShell:

```powershell
$env:RIDE_PAYMENTS = "razorpay"
$env:RAZORPAY_KEY_ID = "rzp_test_YOUR_KEY"
$env:RAZORPAY_KEY_SECRET = "YOUR_TEST_SECRET"
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

In Bash or Zsh, use `export` in place of `$env:` and run the Linux/macOS start command. Use a fresh database when switching between simulated funds and Razorpay test orders. This keeps the test histories distinct.

The server checks the payment signature and provider status before crediting the wallet. If checkout closes before a payment is confirmed, **Wallet → Pending top-ups → Check status** rechecks the order. The optional `payment.captured` webhook uses `RAZORPAY_WEBHOOK_SECRET` and the path `/api/payments/razorpay/webhook` at an HTTPS endpoint reachable by Razorpay. The test suite uses a simulated provider response to check the integration logic. A transaction against a Razorpay account has not been exercised in this project.

[Razorpay web checkout docs](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/) · [Webhook setup and testing](https://razorpay.com/docs/webhooks/validate-test/)

## Source map

| File or folder | Responsibility |
| --- | --- |
| `app/main.py` | App startup, router registration and frontend serving |
| `app/auth.py` | Account registration, password checking, sessions and role checks |
| `app/fleet.py` | Listings, model availability, five-minute holds, pre-bookings and quotes |
| `app/bookings.py` | Reservations, advance, extensions, refunds, QR + OTP pickup, returns, repair deduction and penalties |
| `app/payments.py` | Wallet ledger, linked demo bank account, mock top-ups and optional Razorpay test checkout |
| `app/verification.py` | Camera challenges, licence upload and manual review |
| `app/admin.py` | Customer and shop access, payment monitoring |
| `app/support.py` | Tickets, inspection photos, maintenance, analytics and the audit log |
| `app/schema.sql`, `app/db.py` | SQLite schema, transactions, and demo data |
| `app/static/` | Responsive frontend, illustration assets, and local jsQR decoder |
| `tests/test_rentals.py`, `tests/test_support.py` | API workflow, transaction, dispute, photo and maintenance tests |

## Database and tests

The app creates `data/motolane.db` when it first runs. Set `RIDE_DB` to use another path. To start with real account names and an empty fleet, use a fresh database and run `python -m app.manage create-admin admin@example.com` with your virtual-environment interpreter. The CLI prompts for a password. Sign in as the new admin and create a shopkeeper. Set `RIDE_PAYMENTS=off` to disable top-ups.

Run automated tests from the project folder with the same virtual-environment Python:

```bash
python -m unittest discover -s tests -v
```

The app is a local project implementation. Before handling real customer data, plan deployment safeguards, retention and backup controls, a production payment integration, and an approved identity-verification workflow. The bundled QR decoder is jsQR 1.4.0. Its license is in `app/static/vendor/jsQR-LICENSE.txt`.

## Notes on the demo

- The OTP is shown on the rider's screen because no SMS provider is connected. For a real launch, send it through an SMS service such as MSG91 or Twilio and stop returning it from `/api/bookings`.
- The linked bank account is simulated (opening balance ₹20,000, only the bank name and the last four digits are stored). Real bank debits need a licensed payment provider.
- The pickup-point map uses a Google Maps embed, so it needs an internet connection and does not use an API key.
- The database schema changed (advance, payment method, OTP, holds, pre-bookings). If you have an older `data/motolane.db`, delete the `data/` folder and run `seed-demo` again.

## Open the site on your phone (same Wi-Fi)

1. Start the site with `RUN.bat` (it now listens on `0.0.0.0`, not only `127.0.0.1`).
2. The RUN window prints your PC's address, for example `http://192.168.1.5:8000`. Type that in the phone browser. `127.0.0.1` or `localhost` on a phone points to the phone itself, so it never works there.
3. Phone and PC must be on the same Wi-Fi. Guest or "client isolation" Wi-Fi and mobile data will not work.
4. The first time, Windows Firewall asks to allow Python. Tick **Private networks** and click Allow. If you missed the prompt, run once in an Administrator Command Prompt:
   `netsh advfirewall firewall add rule name="MotoLane" dir=in action=allow protocol=TCP localport=8000 profile=private`
5. Phone browsers only allow the **camera** (QR scan, face clip) on HTTPS or localhost. Over `http://<ip>:8000` the camera pages will not open. For a demo, do the camera steps on the PC, or use an HTTPS tunnel such as Cloudflare Tunnel or ngrok.
