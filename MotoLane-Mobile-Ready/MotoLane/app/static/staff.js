import {
  amountPaise, api, button, date, empty, escape, formButton, heading, icon, input,
  modalBody, money, objectUrl, onClose, open, photos, select, state, status, table, titleCase,
} from "./ui.js";
import {photosDialog} from "./extra.js";

const small = "secondary small";
let inventory = [];
let decoderPromise;

export async function fleet() {
  inventory = await api("/staff/vehicles");
  const isShop = state.user.role === "shopkeeper";
  const add = isShop ? button(`${icon("plus")} List a vehicle`, "vehicle", "", "") : "";
  const cards = inventory.map(v => [
    `<strong>${escape(v.name)}</strong><small>${escape(v.registration)} · ${titleCase(v.kind)}</small>`,
    `${escape(v.location)}<small>${escape(v.shop)}</small>`,
    `${money(v.rate)} / hour`,
    status(v.available && v.shop_enabled ? "available" : "paused"),
    `<div class="actions">${button("Edit", "vehicle", v.id, small)}
      ${button(v.available ? "Pause" : "Enable", "vehicle-toggle", v.id, small)}</div>`,
  ]);
  return heading(isShop ? "My fleet" : "Vehicles",
    "Manage listings, hourly rates, and rental availability.", add)
    + (cards.length ? table(["Vehicle", "Location", "Rate", "Availability", "Actions"], cards, "Vehicle listings") :
      empty("No listed vehicles", isShop ? "Add your first bike or scooter." : "Shopkeeper listings will appear here.", add));
}

function vehicleForm(id) {
  const v = inventory.find(item => item.id === Number(id)) || {};
  open(v.id ? "Edit vehicle" : "List a vehicle", `<form class="stack" data-form="vehicle" data-id="${v.id || ""}">
    ${input("name", "Vehicle name", "text", v.name, 'required maxlength="80"')}
    <div class="grid-2">${input("registration", "Registration", "text", v.registration, 'required maxlength="25"')}
    ${select("kind", "Type", [["bike", "Bike"], ["scooter", "Scooter"]], v.kind)}</div>
    ${input("location", "Pickup location", "text", v.location, 'required maxlength="80" placeholder="e.g. MP Nagar, Bhopal"')}
    <div class="grid-2">${select("transmission", "Transmission", [["Automatic", "Automatic"], ["Manual", "Manual"]], v.transmission)}
    ${select("fuel", "Fuel", [["Petrol", "Petrol"], ["Electric", "Electric"]], v.fuel)}</div>
    <div class="grid-2">${input("rate", "Hourly rate in ₹", "number", v.rate === undefined ? "" : v.rate / 100,
      'required min="1" max="5000" step=".01"')}
    ${select("photo", "Photo", [["", "Auto by vehicle type"], ...Object.entries(photos)], v.photo)}</div>
    <label class="check"><input name="available" type="checkbox" ${v.available !== 0 ? "checked" : ""}> Available for bookings</label>
    ${formButton("Save vehicle")}</form>`);
}

export async function bookings() {
  const bookings = await api("/staff/bookings");
  const rows = bookings.map(b => {
    const missed = b.status === "confirmed" && Date.parse(b.end_at) <= Date.now();
    const actions = [
      b.status === "confirmed" ? button("Cancel & refund", "staff-cancel", b.id, small) : "",
      b.status === "active" ? button("Record return", "return", b.id, "small") : "",
      ["active", "completed"].includes(b.status) ? button(`${icon("camera")} Photos`, "photos", b.id, small) : "",
      ["active", "completed"].includes(b.status) ? button("Add penalty", "penalty", b.id, small) : "",
    ].join("");
    return [
      `<strong>${escape(b.vehicle)}</strong><small>#${b.id} · ${escape(b.customer)}</small>`,
      `${date(b.start_at)}<small>to ${date(b.end_at)}</small>`,
      `${money(b.total)}<small>${b.gst ? `+ ${money(b.gst)} GST · ` : ""}+ ${money(b.deposit)} advance · ${b.payment_method === "account" ? "account" : "wallet"}</small>`,
      status(missed ? "missed" : b.status), `<div class="actions">${actions}</div>`,
    ];
  });
  const pickup = button(`${icon("qr")} Scan pickup QR`, "pickup", "", "");
  return heading(state.user.role === "admin" ? "Platform bookings" : "Shop bookings",
    "Check vehicles out, record returns, and review bookings. Times are in IST.", pickup)
    + (rows.length ? table(["Booking", "Rental slot", "Total", "Status", "Actions"], rows, "Staff bookings") :
      empty("No bookings yet", "Customer reservations will appear here."));
}

export async function penalties() {
  const items = await api("/staff/penalties");
  const rows = items.map(p => [
    `<strong>${escape(p.reason)}</strong><small>${escape(p.vehicle)} · #${p.booking_id}</small>`,
    escape(p.customer), money(p.amount), status(p.status), date(p.created_at),
  ]);
  return heading("Penalties", "Track late-return charges and other rental penalties.")
    + (rows.length ? table(["Reason", "Customer", "Amount", "Status", "Created (IST)"], rows, "Penalties") :
      empty("No penalties yet", "Penalties can be added from an active or completed booking."));
}

function accountForm() {
  open("Create shopkeeper account", `<form class="stack" data-form="shop">
  ${input("name", "Shop name", "text", "", 'required maxlength="80"')}
  ${input("email", "Email", "email", "", 'required maxlength="254"')}
  ${input("password", "Initial password", "password", "", 'required minlength="10" maxlength="128" autocomplete="new-password"')}
  ${formButton("Create account")}</form>`);
}

export async function accounts() {
  const users = await api("/admin/users");
  const customers = users.filter(u => u.role === "customer");
  const shops = users.filter(u => u.role === "shopkeeper");
  const newShop = button(`${icon("plus")} Add shopkeeper`, "shop", "", "");
  const rows = users.map(u => [
    `<strong>${escape(u.name)}</strong><small>${escape(u.email)}</small>`,
    titleCase(u.role), u.role === "customer" ? status(u.verification) : "—", status(u.enabled ? "enabled" : "disabled"),
    u.role === "admin" ? "" : button(u.enabled ? "Disable" : "Enable", "account-toggle", `${u.id}:${!u.enabled}`, small),
  ]);
  return heading("Platform accounts", "Manage riders and shopkeeper access.", newShop) + `
    <div class="grid-3"><div class="card stat"><p>Customers</p><div>${customers.length}</div></div>
      <div class="card stat"><p>Shops</p><div>${shops.length}</div></div>
      <div class="card stat"><p>Verified riders</p><div>${customers.filter(u => u.verification === "approved").length}</div></div></div>
    <section class="section">${table(["Account", "Role", "Identity check", "Status", "Actions"], rows, "User accounts")}</section>`;
}

export async function payments() {
  const [payload, stats] = await Promise.all([api("/admin/payments"), api("/admin/analytics")]);
  const ledger = payload.ledger.map(l => [
    escape(l.customer), titleCase(l.kind), l.booking_id ? `#${l.booking_id}` : "—",
    (l.amount > 0 ? "+" : "−") + money(Math.abs(l.amount)), date(l.created_at),
  ]);
  const accountRows = payload.account_ledger.map(l => [
    escape(l.customer), titleCase(l.kind.replace("_", " ")), l.booking_id ? `#${l.booking_id}` : "—",
    (l.amount > 0 ? "+" : "−") + money(Math.abs(l.amount)), date(l.created_at),
  ]);
  const orders = payload.topups.map(o => [
    escape(o.customer), money(o.amount), o.provider === "demo" ? "Demo" : "Razorpay test",
    status(o.status), date(o.created_at),
  ]);
  return heading("Payments", "Review wallet and account activity, advances, refunds, and test payment orders.")
    + `<div class="grid-3"><article class="card stat"><p>Wallet balances across customers</p>
    <div>${money(payload.ledger.reduce((sum, entry) => sum + entry.amount, 0))}</div></article>
    <article class="card stat"><p>GST collected</p><div>${money(stats.gst_collected)}</div><small>kept after cancellations${state.config.gst_refundable ? " (refund switch is on)" : ""}</small></article>
    <article class="card stat"><p>Refunds paid out</p><div>${money(stats.refunds_total)}</div><small><a href="#refunds">See all refunds</a></small></article></div>`
    + `<section class="section"><div class="section-head"><h2>Wallet ledger</h2></div>
    ${ledger.length ? table(["Customer", "Transaction", "Booking", "Amount", "Date (IST)"], ledger, "Wallet ledger") :
      empty("No wallet activity", "Customer transactions will appear here.")}</section>`
    + `<section class="section"><div class="section-head"><h2>Linked-account activity</h2></div>
    ${accountRows.length ? table(["Customer", "Transaction", "Booking", "Amount", "Date (IST)"], accountRows, "Account ledger") :
      empty("No account payments", "Payments made from a linked bank account appear here.")}</section>`
    + `<section class="section"><div class="section-head"><h2>Payment orders</h2></div>
    ${orders.length ? table(["Customer", "Amount", "Provider", "Status", "Created (IST)"], orders, "Payment orders") :
      empty("No payment orders", "Checkout activity will appear here.")}</section>`;
}

export async function reviews() {
  const submissions = await api("/admin/verifications");
  state.reviews = submissions;
  const rows = submissions.map(v => [
    `<strong>${escape(v.name)}</strong><small>${escape(v.email)}</small>`,
    `•••• ${escape(v.licence_hint)}`, status(v.status), date(v.submitted_at),
    v.status === "pending" ? button("Review evidence", "review", v.user_id, small) : escape(v.notes || "—"),
  ]);
  return heading("Verification queue", "Review licence images and camera challenges submitted by riders.")
    + (rows.length ? table(["Customer", "Licence ending", "Status", "Submitted (IST)", "Review"], rows, "Verification queue") :
      empty("No verification requests", "New customer submissions will appear here."));
}

async function reviewDialog(id) {
  const current = state.reviews.find(r => r.user_id === Number(id));
  if (!current) throw new Error("Refresh the verification queue.");
  const [image, clip] = await Promise.all([
    api(`/admin/verifications/${id}/licence`, {blob: true}),
    api(`/admin/verifications/${id}/face`, {blob: true}),
  ]);
  open(`Verify ${current.name}`, `<form class="stack" data-form="review" data-id="${id}">
    <p>Check the licence number, photo, validity, and the spoken challenge ${escape(current.phrase)}.</p>
    <div class="grid-2"><div class="field"><span>Driving licence</span><img class="proof-img" alt="Submitted driving licence">
      </div><div class="field"><span>Face recording</span><video class="proof-vid" controls playsinline></video></div></div>
    ${select("decision", "Decision", [["approved", "Approve"], ["rejected", "Reject"]])}
    <label class="field"><span>Notes for rider (required if rejected)</span><textarea name="notes" maxlength="300"></textarea></label>
    ${formButton("Save decision")}</form>`, true);
  modalBody.querySelector("img").src = objectUrl(image);
  modalBody.querySelector("video").src = objectUrl(clip);
}

function decoder() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  if (!decoderPromise) {
    decoderPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/static/vendor/jsQR.js";
      script.onload = () => resolve(window.jsQR);
      script.onerror = () => { decoderPromise = null; script.remove(); reject(new Error("QR decoder failed to load.")); };
      document.head.append(script);
    });
  }
  return decoderPromise;
}

function otpDialog(step) {
  open("Enter the rider’s OTP", `<form class="stack" data-form="otp" data-id="${step.booking_id}">
    <div class="banner">${icon("check")} QR verified for <strong>${escape(step.customer)}</strong> · ${escape(step.vehicle)}.<br>
    Step 2 of 2: ask the rider to read out the 6-digit OTP they received.
    <small class="block">Demo mode: the OTP shows on the rider’s <em>My bookings</em> screen.</small></div>
    ${input("otp", "6-digit OTP", "text", "", 'required inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code"')}
    ${formButton("Verify OTP & hand over vehicle")}</form>`);
}

function pickupDialog() {
  open("Verify pickup QR", `<form class="stack" data-form="pickup">
    <p>Step 1 of 2: scan the rider’s QR. A one-time code is then sent to the rider.</p>
    <div class="actions"><button class="btn secondary" type="button" data-scan>${icon("qr")} Scan with camera</button></div>
    <video class="camera" muted playsinline hidden></video><span class="muted" data-scan-note role="status" hidden></span>
    ${input("qr_file", "QR image", "file", "", 'accept="image/png,image/jpeg,image/webp"')}
    ${input("code", "Pickup code", "text", "", 'required minlength="16" maxlength="70" autocomplete="off"')}
    ${formButton("Verify QR & send OTP")}</form>`);
  const form = modalBody.querySelector("form");
  const camera = form.querySelector("video");
  const scanButton = form.querySelector("[data-scan]");
  const note = form.querySelector("[data-scan-note]");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  let alive = true;
  let stream;
  let timer;
  const stop = () => {
    clearInterval(timer);
    stream?.getTracks().forEach(track => track.stop());
    camera.srcObject = null;
    camera.hidden = true;
    scanButton.disabled = false;
  };
  const tell = message => { note.hidden = false; note.textContent = message; };
  onClose(() => { alive = false; stop(); });
  const read = (qr, source, width, height) => {
    if (!width || !height) return false;
    const scale = Math.min(1, 950 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const result = qr(pixels.data, pixels.width, pixels.height);
    if (!result?.data?.startsWith("MotoLane:")) return false;
    form.elements.code.value = result.data;
    tell("Pickup code read. Verify it to record pickup.");
    return true;
  };
  form.elements.qr_file.onchange = async () => {
    const file = form.elements.qr_file.files[0];
    if (!file) return;
    try {
      if (file.size > 5_000_000) throw new Error("Choose a QR image under 5 MB.");
      const [qr, bitmap] = await Promise.all([decoder(), createImageBitmap(file)]);
      try {
        if (alive && !read(qr, bitmap, bitmap.width, bitmap.height)) tell("No MotoLane QR code found in that image.");
      } finally {
        bitmap.close();
      }
    } catch (error) {
      if (alive) tell(error.message);
    }
  };
  scanButton.onclick = async () => {
    scanButton.disabled = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera scanning needs localhost or HTTPS.");
      const qr = await decoder();
      if (!alive) return;
      stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: "environment"}}, audio: false});
      if (!alive) { stop(); return; }
      camera.srcObject = stream;
      camera.hidden = false;
      await camera.play();
      if (!alive) return;
      tell("Hold the QR code in front of the camera.");
      timer = setInterval(() => {
        if (read(qr, camera, camera.videoWidth, camera.videoHeight)) stop();
      }, 330);
    } catch (error) {
      stop();
      if (alive) tell(error.message);
    }
  };
}

export const actions = {
  vehicle: vehicleForm,
  "vehicle-toggle": async (id, ctx) => {
    const v = inventory.find(item => item.id === Number(id));
    await api(`/staff/vehicles/${id}/availability`, {method: "PATCH", data: {enabled: !v.available}});
    await ctx.finish(v.available ? "Vehicle paused for new bookings." : "Vehicle is available for bookings.");
  },
  pickup: pickupDialog,
  return: id => open("Record vehicle return", `<form class="stack" data-form="return" data-id="${id}">
    <p>Booking #${id}. A late return creates a penalty at the rental’s hourly rate. The rider’s refundable advance is returned unless you enter a repair cost.</p>
    ${input("damage_amount", "Repair cost to deduct from the advance (₹, optional)", "number", "", 'min="0" max="10000" step=".01"')}
    ${input("damage_note", "What was damaged?", "text", "", 'maxlength="200" placeholder="e.g. Broken mirror"')}
    <div class="banner">${icon("info")} Compare with the pickup photos before entering a repair cost. The rider can dispute a deduction from Help. Fuel returned lower than at pickup? Add a penalty afterwards with the reason “Fuel”.</div>
    ${formButton("Complete rental")}</form>`),
  "staff-cancel": id => open("Cancel rider’s booking?", `<form class="stack" data-form="staff-cancel" data-id="${id}">
    <p>Booking #${id} will be cancelled. The rent and the advance go back to the account the rider paid from.</p>
    ${formButton("Cancel & refund", "danger")}</form>`),
  penalty: id => open("Add a penalty", `<form class="stack" data-form="penalty" data-id="${id}">
    ${input("amount", "Amount in ₹", "number", "", 'min="1" max="10000" step=".01" required')}
    ${input("reason", "Reason", "text", "", 'minlength="3" maxlength="200" required')}
    ${formButton("Apply penalty")}</form>`),
  shop: accountForm,
  "account-toggle": (value) => {
    const [id, enabled] = value.split(":");
    open(enabled === "true" ? "Enable account?" : "Disable account?", `<form class="stack" data-form="account" data-id="${id}" data-enabled="${enabled}">
      <p>${enabled === "true" ? "The user can sign in again." : "This ends the user’s sessions and blocks sign-in."}</p>
      ${formButton("Confirm")}</form>`);
  },
  review: reviewDialog,
};

export const forms = {
  vehicle: async (fields, form, ctx) => {
    const id = form.dataset.id;
    await api(id ? `/staff/vehicles/${id}` : "/staff/vehicles", {
      method: id ? "PUT" : "POST",
      data: {...fields, photo: fields.photo || null, available: fields.available === "on", rate: amountPaise(fields.rate)},
    });
    await ctx.finish(id ? "Vehicle updated." : "Vehicle listed.");
  },
  pickup: async ({code}, _form, ctx) => {
    const step = await api("/staff/pickup", {method: "POST", data: {code}});
    if (!step.otp_required) {
      await ctx.finish(`Booking #${step.booking.id} is already checked out.`);
      return;
    }
    otpDialog(step);
  },
  otp: async ({otp}, form, ctx) => {
    const b = await api("/staff/pickup/confirm", {method: "POST", data: {booking_id: Number(form.dataset.id), otp}});
    await ctx.finish(`OTP verified. ${b.vehicle} handed over (booking #${b.id}). Add pickup photos now.`);
    await photosDialog(b.id, "pickup");
  },
  return: async (fields, form, ctx) => {
    const damage = fields.damage_amount ? amountPaise(fields.damage_amount) : 0;
    const done = await api(`/staff/bookings/${form.dataset.id}/return`, {
      method: "POST", data: {damage_amount: damage, damage_note: fields.damage_note || ""},
    });
    await ctx.finish(`Return recorded. Advance returned: ${money(done.deposit_returned)}. Add return photos now.`);
    await photosDialog(done.id, "return");
  },
  "staff-cancel": async (_data, form, ctx) => {
    await api(`/staff/bookings/${form.dataset.id}/cancel`, {method: "POST"});
    await ctx.finish("Booking cancelled and rider refunded.");
  },
  penalty: async (fields, form, ctx) => {
    await api(`/staff/bookings/${form.dataset.id}/penalties`, {
      method: "POST", data: {amount: amountPaise(fields.amount), reason: fields.reason},
    });
    await ctx.finish("Penalty applied.");
  },
  shop: async (data, _form, ctx) => {
    await api("/admin/shopkeepers", {method: "POST", data});
    await ctx.finish("Shopkeeper account created.");
  },
  account: async (_data, form, ctx) => {
    await api(`/admin/users/${form.dataset.id}`, {method: "PATCH", data: {enabled: form.dataset.enabled === "true"}});
    await ctx.finish("Account updated.");
  },
  review: async (data, form, ctx) => {
    await api(`/admin/verifications/${form.dataset.id}/review`, {method: "POST", data});
    await ctx.finish("Verification decision saved.");
  },
};
