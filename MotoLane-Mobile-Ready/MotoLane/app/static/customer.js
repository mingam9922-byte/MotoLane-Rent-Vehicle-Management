import {
  amountPaise, api, button, close, date, empty, escape, formButton, futureInput, go, gstOf, heading, icon, input,
  istInput, modalBody, money, notice, objectUrl, onClose, open, photoUrl, refreshUser, select, state, status,
  table, titleCase, toInstant,
} from "./ui.js";

const homeButton = '<a class="btn" href="#browse">Browse rides</a>';
const types = [["", "All rides"], ["scooter", "Scooters"], ["bike", "Bikes"]];
const paymentTitle = mode => mode === "razorpay" ? "Razorpay test checkout" : "Simulated payment";
const mapSrc = place => `https://maps.google.com/maps?q=${encodeURIComponent(place)}&z=15&output=embed`;
const mapLink = place => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
let draft = null;

function groupModels(list) {
  const models = new Map();
  for (const v of list) {
    if (!models.has(v.name)) models.set(v.name, {...v, units: 0, free: 0, places: new Set(), next: null});
    const group = models.get(v.name);
    group.units += 1;
    group.free += v.slot_free ? 1 : 0;
    group.places.add(v.location);
    if (v.next_booking_at && (!group.next || v.next_booking_at < group.next)) group.next = v.next_booking_at;
  }
  return [...models.values()];
}

function vehicleCard(g) {
  const free = g.free > 0;
  const slot = state.search.start_at && state.search.end_at;
  const badge = free ?
    `<span class="avail good">${icon("check")} ${g.free} of ${g.units} available ${slot ? "for your slot" : "now"}</span>` :
    `<span class="avail bad">${icon("clock")} ${slot ? "Booked for this slot" : "Booked right now"}</span>`;
  const next = g.next ? `<div class="next-booking inline">${icon("clock")} Next booking starts ${date(g.next)}</div>` : "";
  const action = free ? button("Book now", "book", g.name, "") : button("Pre-book", "prebook-start", g.name, "accent");
  return `<article class="vehicle-card${free ? "" : " is-taken"}">
    <div class="vehicle-photo"><img src="${photoUrl(g.photo, g.kind)}" alt="${escape(g.name)}" width="832" height="566" loading="lazy">
      <span class="pill">${escape(titleCase(g.kind))}</span>${badge}</div>
    <div class="vehicle-body"><h3>${escape(g.name)}</h3>
      <div class="vehicle-place inline">${icon("location")}${escape([...g.places].join(" · "))}</div>${next}
      <div class="vehicle-specs"><span class="chip">${icon("gear")}${escape(g.transmission)}</span>
      <span class="chip">${icon("bolt")}${escape(g.fuel)}</span>
      <span class="chip">${icon("shield")}${money(g.deposit)} advance</span></div>
      <div class="split vehicle-detail"><span class="price">${money(g.rate)} <small>/ hour</small></span>
      <div class="actions">${button("Details", "details", g.name, "ghost small")}${action}</div></div></div></article>`;
}

function mapSection(places) {
  const list = places.length ? places : ["MP Nagar, Bhopal"];
  return `<section class="section map-section" aria-labelledby="map-title">
    <div class="section-head"><div><h2 id="map-title">Find our pickup points</h2>
    <p>Collect and return your ride at the shop. Choose a location to see it on the map.</p></div></div>
    <div class="map-card"><div class="map-side"><div class="map-list">${list.map((place, i) =>
      `<button type="button" class="map-chip" data-action="map" data-value="${escape(place)}" aria-pressed="${i === 0}">${icon("location")}${escape(place)}</button>`
    ).join("")}</div>
    <a class="btn secondary" data-map-link target="_blank" rel="noopener" href="${mapLink(list[0])}">Open in Google Maps</a>
    <p class="muted">Bring your driving licence. Pickup uses a QR code and a one-time code.</p></div>
    <iframe class="map-frame" data-map title="Pickup location map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="${mapSrc(list[0])}"></iframe></div></section>`;
}

const stages = [
  ["user", "Create your account", "Sign up with your email in under a minute. Riders, shopkeepers and admins each get their own portal.",
    ["Use any email and a password of 10+ characters", "Try the demo accounts from Sign in if you only want to look around"]],
  ["shield", "Get your licence checked, once", "Upload a photo of your driving licence and record a seven-second face clip while reading out a few digits. An administrator reviews it by hand.",
    ["You only do this once", "Booking opens as soon as you are approved", "Your files are cleared after the review"]],
  ["search", "Pick a ride and a time slot", "Search by area and by pickup and return time. Each card shows how many units are free for your slot, and when the next booking starts.",
    ["Fully booked? Choose Pre-book and we mark it Ready when a unit frees up", "Rentals run from one hour up to seven days"]],
  ["wallet", "Pay: rent, GST and a refundable advance", "Pick your wallet or your linked bank account. Only the one you choose is charged. We hold the vehicle for five minutes while you pay.",
    ["Rent is charged for each started hour", "GST is added on the rent", "The advance is a deposit, ₹500 for scooters and ₹1,000 for bikes"]],
  ["qr", "Show your QR, read out the OTP", "At the shop, show your booking QR. The shop scans it and you read out the one-time code. The shop then photographs the vehicle so its condition is on record.",
    ["Bring your driving licence", "Pickup opens at your booked time"]],
  ["clock", "Ride, and extend whenever you need", "Need more time? Open My bookings and choose Extend. You see the extra rent and GST first, and it is paid from the same wallet or account. Late returns are charged per started hour.",
    ["Extend before or during the ride, if no one else has the vehicle next", "Cancel before pickup for a refund"]],
  ["bike", "Return it, get your advance back", "The shop records the return and takes return photos. Your advance comes back to where it was paid from, less any repair cost. Not happy with a charge or a ride? Raise it under Complaints.",
    ["Return with the fuel level you started with", "Dispute a repair deduction with the photos as evidence", "Claim up to ₹500 if you refuelled above the pickup level"]],
];

function journey() {
  const pct = state.config.gst_percent ?? 0;
  const rate = 6900, hours = 3, rent = rate * hours, gst = gstOf(rent), advance = 50000;
  const keeps = state.config.gst_refundable ? "GST is refunded too." : `The ${money(gst)} GST is not refunded.`;
  const faq = [
    ["What do I need to rent?", "A valid driving licence, a verified MotoLane account and enough balance in your wallet or linked account for the rent, GST and advance."],
    ["What is the advance?", "A refundable deposit, ₹500 for a scooter and ₹1,000 for a bike. It comes back after a safe return. If something is damaged, the shop deducts the repair cost from it and returns the rest."],
    ["What happens if I cancel?", `Cancel any time before pickup. The rent and the advance go back to the account you paid from. ${keeps}`],
    ["Can I keep the bike longer?", "Yes. Use Extend on your booking, before or during the ride. If the vehicle is booked by someone else right after you, the extension is declined."],
    ["What if I disagree with a charge?", "Open Complaints, pick the booking and choose Damage dispute. The shop and the admin compare the pickup and return photos and can refund you to your wallet."],
    ["Who gets the late fee?", "Each started hour past your return time is charged at the rental's hourly rate, and the rider can see and pay it from the same screen."],
  ];
  return `<section class="section journey" id="how" aria-labelledby="how-title">
    <div class="section-head"><div><h2 id="how-title">How MotoLane works</h2><p>Keep scrolling. This is the whole rental, from sign-up to getting your advance back.</p></div></div>
    <ol class="timeline">${stages.map(([name, title, text, points], i) => `<li class="stage">
      <span class="stage-dot">${icon(name)}</span>
      <div class="stage-card"><h3>${i + 1}. ${title}</h3><p>${text}</p>
      <ul class="ticks">${points.map(p => `<li>${icon("check")}<span>${p}</span></li>`).join("")}</ul></div></li>`).join("")}</ol>
    <div class="grid-2 section">
      <article class="card bill"><h3>Your bill, explained</h3><p class="muted">Example: Honda Activa 6G for ${hours} hours</p>
        <dl class="summary"><div><dt>Rent · ${hours} × ${money(rate)}</dt><dd>${money(rent)}</dd></div>
        <div><dt>GST ${pct}% on rent</dt><dd>${money(gst)}</dd></div>
        <div><dt>Refundable advance</dt><dd>${money(advance)}</dd></div>
        <div class="total"><dt>You pay now</dt><dd>${money(rent + gst + advance)}</dd></div></dl>
        <p class="muted">After a safe return you get ${money(advance)} back. If you cancel before pickup, the rent and advance go back. ${keeps}</p></article>
      <article class="card faq"><h3>Common questions</h3>${faq.map(([q, a]) =>
        `<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</article></div></section>`;
}

let browseRequest = 0;

export async function browse() {
  const request = ++browseRequest;
  const {location, start_at, end_at} = state.search;
  const query = new URLSearchParams();
  if (location) query.set("location", location);
  if (state.filter) query.set("kind", state.filter);
  if (start_at && end_at) {
    query.set("start_at", toInstant(start_at));
    query.set("end_at", toInstant(end_at));
  }
  let error = "";
  let results = [];
  try {
    results = await api(`/vehicles?${query}`);
  } catch (failure) {
    error = failure.message;
  }
  if (request === browseRequest) state.vehicles = results;
  const models = groupModels(results);
  const places = [...new Set(results.map(v => v.location))].sort();
  const where = location ? " in " + escape(location) : "";
  const count = `${models.length} ${models.length === 1 ? "model" : "models"} · ${results.length} vehicles`;
  const resultsText = start_at && end_at ? `${count} for your selected time${where}` : `${count}${where}`;
  return `<section class="hero"><div class="hero-copy">
    <div class="kicker">${icon("bike")} Hourly bike &amp; scooter rentals</div>
    <h1>Pick a ride.<br>Be moving in minutes.</h1>
    <p>Book by the hour, pay from your wallet or bank account, and collect with a QR code and a one-time code.</p>
    <div class="actions">${button("Find a ride", "explore", "", "light")}
    ${button("How it works", "explore-how", "", "ghost-light")}${button("Pickup points", "explore-map", "", "ghost-light")}</div>
    <ul class="hero-stats"><li><strong>${results.length || 10}</strong><span>vehicles</span></li>
    <li><strong>${money(Math.min(...results.map(v => v.rate), 5900))}</strong><span>from / hour</span></li><li><strong>100%</strong><span>advance refundable</span></li></ul>
  </div></section>
  <form class="search-panel" data-form="search" id="ride-search" aria-label="Search rides">
    ${input("location", "Pickup location", "search", location, 'placeholder="e.g. MP Nagar" maxlength="80"')}
    ${input("start_at", "Pickup date & time (IST)", "datetime-local", start_at)}
    ${input("end_at", "Return date & time (IST)", "datetime-local", end_at)}
    <button class="btn" type="submit">${icon("search")} Search rides</button>
    <p class="dialog-error" data-error role="alert" hidden></p>
  </form>
  <section class="section" id="fleet" aria-labelledby="fleet-title">
    <div class="section-head"><div><h2 id="fleet-title">Choose your ride</h2><p>${resultsText}</p></div>
      <div class="filters" aria-label="Vehicle types">${types.map(([key, label]) =>
        `<button type="button" data-action="filter" data-value="${key}" aria-pressed="${state.filter === key}">${label}</button>`
      ).join("")}</div>
    </div>
    ${error ? empty("Search needs an update", escape(error), button("Clear search", "clear-search")) :
      models.length ? `<div class="vehicle-grid">${models.map(vehicleCard).join("")}</div>` :
      empty("No rides found", "Try another time, location, or vehicle type.", button("Clear search", "clear-search"))}
  </section>
  ${journey()}
  ${mapSection(places)}`;
}

function quoteWindow(data) {
  if (!data.start_at || !data.end_at) throw new Error("Choose a pickup and a return time.");
  const from = new Date(toInstant(data.start_at));
  const until = new Date(toInstant(data.end_at));
  if (from <= new Date()) throw new Error("Choose a future pickup time.");
  if (!Number.isFinite(until - from) || until <= from || (until - from) > 7 * 24 * 3600_000) {
    throw new Error("Choose a return after pickup and within seven days.");
  }
  return {start_at: from.toISOString(), end_at: until.toISOString()};
}

const hoursBetween = (a, b) => Math.ceil((Date.parse(b) - Date.parse(a)) / 3600_000);

async function slotDialog(model, login, mode = "book", preset = null) {
  const group = state.vehicles.filter(item => item.name === model);
  if (!group.length) throw new Error("Search for the vehicle again.");
  if (!state.user) {
    state.afterLogin = model;
    login();
    return;
  }
  if (state.user.verification?.status !== "approved") {
    open("Identity verification required",
      `<div class="stack"><p>Get your driving licence and face clip reviewed before booking this ride.</p>
      <a class="btn" href="#verification" data-action="close">Go to verification</a></div>`);
    return;
  }
  const v = group[0];
  const start = preset?.start || state.search.start_at || futureInput();
  const end = preset?.end || state.search.end_at || istInput(Date.parse(toInstant(start)) + 3600_000);
  const booking = mode === "book";
  open(`${booking ? "Book" : "Pre-book"} ${v.name}`, `<form data-form="slot" data-model="${escape(v.name)}" data-mode="${mode}"
    data-rate="${v.rate}" data-deposit="${v.deposit}" class="stack">
    <div class="mini-vehicle"><img src="${photoUrl(v.photo, v.kind)}" alt=""><div><strong>${escape(v.name)}</strong>
    <span class="muted">${money(v.rate)} per started hour</span></div></div>
    ${booking ? "" : `<div class="banner">${icon("info")} Pre-booking puts you in line for this model. When a unit frees up for your slot, it shows as <b>Ready</b> in My bookings and you can pay to confirm.</div>`}
    <div class="grid-2">${input("start_at", "Pickup (IST)", "datetime-local", start, "required")}
    ${input("end_at", "Return (IST)", "datetime-local", end, "required")}</div>
    <div class="banner split"><span>Rental total</span><strong data-quote>—</strong></div>
    <p class="muted advance-line">${icon("shield")} Plus a refundable advance of ${money(v.deposit)} at payment.</p>
    ${formButton(booking ? "Check availability & continue" : "Join the pre-booking list")}</form>`);
  const form = modalBody.querySelector("form");
  const update = () => {
    const fields = Object.fromEntries(new FormData(form));
    const hours = fields.start_at && fields.end_at ?
      hoursBetween(toInstant(fields.start_at), toInstant(fields.end_at)) : 0;
    form.querySelector("[data-quote]").textContent = hours > 0 ? money(hours * v.rate) : "—";
  };
  form.addEventListener("input", update);
  update();
}

export const bookDialog = (model, login) => slotDialog(model, login, "book");

function takenStep() {
  const {model, win, units} = draft;
  open("Fully booked for this slot", `<div class="stack">
    <div class="banner warn">${icon("clock")} Every ${escape(model)} is taken for ${date(win.start_at)} – ${date(win.end_at)} IST
    (booked, or being booked by another rider right now).</div>
    <p>Join the pre-booking list instead. We’ll mark it <b>Ready</b> in My bookings as soon as a unit becomes free for your slot.</p>
    <div class="actions">${button("Pre-book this slot", "prebook-confirm", "", "")}${button("Choose another time", "close", "", "secondary")}</div></div>`);
}

async function paymentStep() {
  const wallet = await api("/wallet");
  const {model, hold, hours, rate} = draft;
  const rent = hours * rate;
  const account = wallet.account;
  draft.rent = rent;
  draft.gst = gstOf(rent);
  draft.balances = {wallet: wallet.balance, account: account?.balance ?? null};
  draft.accountLabel = account ? `${account.bank} ••${account.last4}` : "";
  open(`Pay for ${model}`, `<form data-form="pay" class="stack">
    <div class="hold-timer">${icon("clock")} We’re holding this vehicle for you · <b data-left>5:00</b></div>
    <dl class="summary"><div><dt>Rental · ${hours} hour${hours === 1 ? "" : "s"} × ${money(rate)}</dt><dd>${money(rent)}</dd></div>
    <div><dt>GST ${state.config.gst_percent ?? 0}% on rent</dt><dd>${money(draft.gst)}</dd></div>
    <div><dt>Refundable advance</dt><dd>${money(hold.deposit)}</dd></div>
    <div class="total"><dt>Total today</dt><dd>${money(rent + draft.gst + hold.deposit)}</dd></div></dl>
    <fieldset class="methods"><legend>Pay from</legend>
      <label class="method"><input type="radio" name="method" value="wallet" checked>
        <span class="method-icon">${icon("wallet")}</span><span><b>MotoLane wallet</b><small>Balance ${money(wallet.balance)}</small></span></label>
      <label class="method${account ? "" : " disabled"}"><input type="radio" name="method" value="account" ${account ? "" : "disabled"}>
        <span class="method-icon">${icon("bank")}</span><span><b>${account ? escape(`${account.bank} ••${account.last4}`) : "Bank account"}</b>
        <small>${account ? `Balance ${money(account.balance)}` : "Not linked yet. Add one in Wallet."}</small></span></label></fieldset>
    <p class="muted">Only the option you choose is charged. The other stays untouched.</p>
    ${formButton("Continue")}</form>`);
  const left = modalBody.querySelector("[data-left]");
  const tick = () => {
    const seconds = Math.max(0, Math.floor((Date.parse(hold.expires_at) - Date.now()) / 1000));
    left.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    if (!seconds) {
      close();
      notice("Your hold expired. Choose your slot again.", true);
    }
  };
  const timer = setInterval(tick, 1000);
  onClose(() => clearInterval(timer));
  tick();
}

function advanceStep() {
  const {hold, rent, gst, method, model} = draft;
  const source = method === "account" ? draft.accountLabel : "your MotoLane wallet";
  const balance = draft.balances[method];
  if (balance !== null && balance < rent + gst + hold.deposit) {
    throw new Error("That balance is too low for rent plus the advance. Pick another option or add funds.");
  }
  open("Refundable advance", `<form class="stack advance-popup" data-form="confirm">
    <div class="advance-hero"><span class="step-icon big">${icon("shield")}</span>
    <h3>${money(hold.deposit)} advance is collected with your booking</h3>
    <p>It is a deposit, not a fee. Here is how it works:</p></div>
    <ul class="ticks"><li>${icon("check")}<span>Charged together with the rent, only from <b>${escape(source)}</b>.</span></li>
    <li>${icon("check")}<span>Returned <b>in full</b> to the same place once you bring the vehicle back safely.</span></li>
    <li>${icon("check")}<span>If the vehicle is damaged, the shop deducts the <b>repair cost</b> from this advance and returns the rest.</span></li>
    <li>${icon("check")}<span>Cancel before pickup and you get the rent and the advance back. ${gst ? (state.config.gst_refundable ? "GST is refunded too." : `The ${money(gst)} GST is not refunded.`) : ""}</span></li></ul>
    <dl class="summary"><div><dt>${escape(model)} rental</dt><dd>${money(rent)}</dd></div>
    <div><dt>GST ${state.config.gst_percent ?? 0}%</dt><dd>${money(gst)}</dd></div>
    <div><dt>Refundable advance</dt><dd>${money(hold.deposit)}</dd></div>
    <div class="total"><dt>You pay now</dt><dd>${money(rent + gst + hold.deposit)}</dd></div></dl>
    <label class="check"><input type="checkbox" required> I understand the advance and the repair-cost deduction.</label>
    ${formButton(`Agree &amp; pay ${money(rent + gst + hold.deposit)}`)}</form>`);
}

function findBooking(id) {
  const booking = state.bookings.find(item => item.id === Number(id));
  if (!booking) throw new Error("Open My bookings and try again.");
  return booking;
}

const fromWhere = method => method === "account" ? "linked bank account" : "MotoLane wallet";

export async function bookings() {
  const [bookings, penalties, prebookings] = await Promise.all([api("/bookings"), api("/penalties"), api("/prebookings")]);
  state.bookings = bookings;
  state.prebookings = prebookings;
  const cards = bookings.map(b => {
    const confirmed = b.status === "confirmed" && Date.parse(b.end_at) > Date.now();
    const cancel = confirmed && Date.parse(b.start_at) > Date.now();
    const actions = [
      confirmed ? button(`${icon("qr")} Pickup QR`, "qr", b.id, "small") : "",
      cancel ? button("Cancel booking", "cancel", b.id, "secondary small") : "",
      confirmed || b.status === "active" ? button(`${icon("clock")} Extend time`, "extend", b.id, "small") : "",
      ["active", "completed"].includes(b.status) ? button(`${icon("camera")} Photos`, "photos", b.id, "secondary small") : "",
      button("Report a problem", "ticket-new", b.id, "secondary small"),
    ].join("");
    const displayStatus = b.status === "confirmed" && !confirmed ? "missed" : b.status;
    const closed = ["completed", "cancelled"].includes(b.status);
    const advance = !b.deposit ? "" : closed ?
      `Advance ${money(b.deposit)} · returned ${money(b.deposit_returned)}${b.damage_charge ? ` (repair deduction ${money(b.damage_charge)}${b.damage_note ? `: ${escape(b.damage_note)}` : ""})` : ""}` :
      `Advance ${money(b.deposit)} held · refunded after a safe return`;
    const otp = b.pickup_otp ? `<div class="otp-box" role="status"><span>${icon("key")} Pickup OTP</span><strong>${escape(b.pickup_otp)}</strong>
      <small>The shop scanned your QR. Read this code to the shopkeeper. Valid for 5 minutes.</small></div>` : "";
    return `<article class="card booking-card"><div class="split"><h3>${escape(b.vehicle)}</h3>${status(displayStatus)}</div>
    <p>${escape(b.location)} · Booking #${b.id}</p><p class="muted">Pickup ${date(b.start_at)} IST<br>Return ${date(b.end_at)} IST</p>${otp}
    <p class="muted">${money(b.total)} rent${b.gst ? ` + ${money(b.gst)} GST` : ""} paid from ${fromWhere(b.payment_method)}${advance ? `<br>${advance}` : ""}</p>
    <div class="split"><strong>${money(b.total + b.gst + b.deposit)}</strong><div class="actions">${actions}</div></div></article>`;
  }).join("");
  const waiting = prebookings.filter(p => p.status !== "cancelled" && p.status !== "converted");
  const prebookCards = waiting.map(p => `<article class="card booking-card"><div class="split"><h3>${escape(p.model)}</h3>${status(p.status)}</div>
    <p class="muted">Wanted ${date(p.start_at)} to ${date(p.end_at)} IST</p>
    <p class="muted">${p.status === "ready" ? "A unit is free for your slot now. Confirm it before someone else does." :
      p.status === "expired" ? "That pickup time has passed." : "We’re watching for a free unit for this slot."}</p>
    <div class="actions">${p.status === "ready" ? button("Book now", "prebook-claim", p.id, "small") : ""}
    ${p.status !== "expired" ? button("Cancel", "prebook-cancel", p.id, "secondary small") : ""}</div></article>`).join("");
  const penaltyRows = penalties.map(p => [
    `<strong>${escape(p.reason)}</strong><small>${escape(p.vehicle)} · #${p.booking_id}</small>`,
    money(p.amount), status(p.status),
    p.status === "pending" ? button("Pay now", "pay-penalty", p.id, "small") : date(p.paid_at),
  ]);
  return heading("My bookings", "Pickup times, OTP, advances, cancellations, and charges.", homeButton)
    + (cards ? `<div class="booking-list">${cards}</div>` : empty("No bookings yet", "Your rentals will appear here.", homeButton))
    + (prebookCards ? `<section class="section"><div class="section-head"><h2>Pre-bookings</h2></div>
      <div class="booking-list">${prebookCards}</div></section>` : "")
    + `<section class="section"><div class="section-head"><h2>Penalties</h2></div>
    ${penaltyRows.length ? table(["Charge", "Amount", "Status", ""], penaltyRows, "Booking penalties") :
    empty("No penalties", "Any late-return or other shop charges will appear here.")}</section>`;
}

export async function wallet() {
  const data = await api("/wallet");
  state.wallet = data;
  const account = data.account;
  const merged = [
    ...data.transactions.map(r => ({...r, source: "Wallet"})),
    ...(account?.transactions || []).map(r => ({...r, source: "Bank account"})),
  ].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const list = merged.map(row => [
    `<strong>${escape(titleCase(row.kind.replace("_", " ")))}</strong>${row.booking_id ? `<small>Booking #${row.booking_id}</small>` : ""}`,
    row.source, date(row.created_at), `<span class="${row.amount > 0 ? "money-plus" : ""}">
    ${row.amount > 0 ? "+" : "−"}${money(Math.abs(row.amount))}</span>`,
  ]);
  const pending = data.pending.map(p => [
    money(p.amount), date(p.created_at), button("Check status", "recheck", p.id, "small secondary"),
  ]);
  return heading("Wallet & accounts", "Pay rentals, advances, extensions, and penalties from the source you prefer.")
    + `<div class="grid-2 pay-cards"><article class="card money-card"><div class="split"><span class="step-icon">${icon("wallet")}</span>
      ${data.mode === "off" ? "" : button(`${icon("plus")} Add funds`, "topup", "", "")}</div>
      <p>MotoLane wallet</p><div class="price">${money(data.balance)}</div>
      ${data.mode === "off" ? "" : `<p class="muted">${paymentTitle(data.mode)} · no real money moves</p>`}</article>
      <article class="card money-card">${account ? `<div class="split"><span class="step-icon">${icon("bank")}</span><span class="pill good">Linked</span></div>
      <p>${escape(account.bank)} ••${escape(account.last4)}</p><div class="price">${money(account.balance)}</div>
      <p class="muted">Demo account · simulated balance</p>` :
      `<div class="split"><span class="step-icon">${icon("bank")}</span>${button(`${icon("plus")} Link account`, "link-account", "", "secondary")}</div>
      <p>Bank account</p><p class="muted">Link a demo account to pay straight from it. Only the bank name and the last four digits are stored.</p>`}</article></div>`
    + (pending.length ? `<section class="section"><div class="section-head"><h2>Pending top-ups</h2></div>
       ${table(["Amount", "Created", ""], pending, "Pending top-ups")}</section>` : "")
    + `<section class="section"><div class="section-head"><h2>Transaction history</h2></div>
      ${list.length ? table(["Transaction", "Source", "Date (IST)", "Amount"], list, "Payment history") :
        empty("No transactions yet", "Payments and refunds will appear here.")}</section>`;
}

export async function verification() {
  await refreshUser();
  const current = state.user.verification;
  const approved = current.status === "approved";
  const pending = current.status === "pending";
  const message = {
    approved: "Your licence and face verification have been approved. You can book a ride.",
    pending: "An administrator will review your licence image and face challenge. Check back here for the decision.",
    rejected: "Your submission needs another review. Submit a new licence image and face clip.",
    unverified: "Upload a licence image and record a short live camera challenge.",
  }[current.status];
  return heading("Identity verification", "Verification is required before your first rental.")
    + `<section class="card stack"><div class="split"><h2>Driving licence &amp; face check</h2>${status(current.status)}</div>
      <p>${message}</p>${current.notes ? `<div class="banner">${escape(current.notes)}</div>` : ""}
      ${current.licence_hint ? `<p class="muted">Licence ending in ${escape(current.licence_hint)}</p>` : ""}
      <div class="actions">${approved ? homeButton : pending ? button("Refresh status", "refresh") :
      button("Start verification", "verify", "", "")}</div></section>`;
}

async function startVerification() {
  const challenge = await api("/verification/challenge", {method: "POST"});
  open("Verify your identity", `<form class="stack" data-form="verification">
    ${input("licence_number", "Driving licence number", "text", "", 'required maxlength="32" autocomplete="off"')}
    ${input("licence", "Licence photo (JPG or PNG, up to 4 MB)", "file", "", 'accept="image/jpeg,image/png" required')}
    <div class="banner">Look into the camera and say these digits aloud.
    <div class="challenge">${escape(challenge.phrase)}</div>
    <small>Challenge expires at ${date(challenge.expires_at)} IST.</small></div>
    <video class="camera" playsinline muted hidden></video>
    <div class="actions"><button class="btn secondary" type="button" data-record>Start camera &amp; record</button>
    <span class="muted" role="status" data-camera-status></span></div>
    <label class="check"><input name="consent" type="checkbox" required>
      I consent to an administrator reviewing these files to check my identity. Use sample proof when demonstrating this project.</label>
    ${formButton("Submit for review")}</form>`);
  const form = modalBody.querySelector("form");
  const preview = form.querySelector("video");
  const recordButton = form.querySelector("[data-record]");
  const note = form.querySelector("[data-camera-status]");
  form.challenge = challenge.token;
  let stream;
  let timer;
  let alive = true;
  onClose(() => {
    alive = false;
    clearTimeout(timer);
    stream?.getTracks().forEach(track => track.stop());
  });
  recordButton.onclick = async () => {
    recordButton.disabled = true;
    form.clip = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Webcam recording needs a supported browser on localhost or HTTPS.");
      }
      stream = await navigator.mediaDevices.getUserMedia({
        video: {width: {ideal: 640}, height: {ideal: 480}, facingMode: "user"}, audio: true,
      });
      if (!alive) { stream.getTracks().forEach(track => track.stop()); return; }
      preview.srcObject = stream;
      preview.hidden = false;
      await preview.play();
      if (!alive) return;
      const type = ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]
        .find(value => MediaRecorder.isTypeSupported(value));
      if (!type) throw new Error("This browser cannot record WebM or MP4.");
      const recorder = new MediaRecorder(stream, {mimeType: type, videoBitsPerSecond: 800_000});
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        preview.srcObject = null;
        if (!alive) return;
        const mime = recorder.mimeType.split(";")[0];
        form.clip = new Blob(chunks, {type: mime});
        preview.src = objectUrl(form.clip);
        preview.controls = true;
        preview.muted = false;
        note.textContent = "Clip captured. Review it before submitting.";
        recordButton.textContent = "Record again";
        recordButton.disabled = false;
      };
      preview.controls = false;
      preview.muted = true;
      recorder.start();
      note.textContent = "Recording for seven seconds. Say the digits now.";
      timer = setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, 7000);
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      if (alive) {
        note.textContent = error.message;
        recordButton.disabled = false;
      }
    }
  };
}

let checkoutScript;
function loadCheckout() {
  if (window.Razorpay) return Promise.resolve();
  if (!checkoutScript) {
    checkoutScript = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.onload = resolve;
      script.onerror = () => { checkoutScript = null; script.remove(); reject(new Error("Couldn't load Razorpay test checkout.")); };
      document.head.append(script);
    });
  }
  return checkoutScript;
}

export const actions = {
  explore: () => document.querySelector("#ride-search")?.scrollIntoView({behavior: "smooth", block: "start"}),
  filter: async (value, ctx) => {
    state.filter = value;
    const form = document.querySelector("#ride-search");
    if (form) state.search = Object.fromEntries(new FormData(form));
    await ctx.draw();
    document.querySelector(`[data-action="filter"][data-value="${state.filter}"]`)?.focus({preventScroll: true});
  },
  "clear-search": async (_value, ctx) => {
    state.search = {location: "", start_at: "", end_at: ""};
    state.filter = "";
    await ctx.draw();
  },
  "explore-how": () => document.querySelector("#how")?.scrollIntoView({behavior: "smooth", block: "start"}),
  "explore-map": () => document.querySelector(".map-section")?.scrollIntoView({behavior: "smooth", block: "start"}),
  map: place => {
    const frame = document.querySelector("[data-map]");
    if (frame) frame.src = mapSrc(place);
    const link = document.querySelector("[data-map-link]");
    if (link) link.href = mapLink(place);
    document.querySelectorAll(".map-chip").forEach(chip => chip.setAttribute("aria-pressed", String(chip.dataset.value === place)));
  },
  book: (model, ctx) => bookDialog(model, ctx.login),
  details: (model, ctx) => {
    const group = state.vehicles.filter(item => item.name === model);
    if (!group.length) throw new Error("Search for the vehicle again.");
    const g = groupModels(group)[0];
    const places = [...g.places];
    open(g.name, `<div class="stack detail">
      <div class="detail-photo"><img src="${photoUrl(g.photo, g.kind)}" alt="${escape(g.name)}"></div>
      <dl class="spec-grid">
        <div><dt>Type</dt><dd>${escape(titleCase(g.kind))}</dd></div><div><dt>Gearbox</dt><dd>${escape(g.transmission)}</dd></div>
        <div><dt>Fuel</dt><dd>${escape(g.fuel)}</dd></div><div><dt>Rate</dt><dd>${money(g.rate)} / hour<small> + ${state.config.gst_percent ?? 0}% GST</small></dd></div>
        <div><dt>Refundable advance</dt><dd>${money(g.deposit)}</dd></div><div><dt>Units</dt><dd>${g.free} free of ${g.units} for this slot</dd></div>
      </dl>
      <div><b>Pickup points</b><p class="muted">${places.map(escape).join(" · ")}</p></div>
      <ul class="ticks"><li>${icon("check")}<span>Carry your driving licence. Pickup uses a QR code and a one-time code.</span></li>
        <li>${icon("check")}<span>The shop photographs the vehicle at pickup and return, so condition is on record.</span></li>
        <li>${icon("check")}<span>Return with the fuel level you started with. Refuelled above that? Claim up to ₹500 under Help.</span></li></ul>
      <div class="actions">${g.free ? button("Book now", "book", g.name, "") : button("Pre-book", "prebook-start", g.name, "accent")}
      ${button("Close", "close", "", "secondary")}</div></div>`, true);
  },
  "prebook-start": (model, ctx) => slotDialog(model, ctx.login, "prebook"),
  "prebook-confirm": async () => {
    await api("/prebookings", {method: "POST", data: {model: draft.model, ...draft.win}});
    draft = null;
    close();
    go("bookings");
    notice("You’re on the pre-booking list. We’ll mark it Ready when a unit frees up.");
  },
  "prebook-claim": async (id, ctx) => {
    const p = state.prebookings.find(item => item.id === Number(id));
    if (!p) throw new Error("Open My bookings and try again.");
    state.vehicles = await api("/vehicles");
    await slotDialog(p.model, ctx.login, "book", {start: istInput(p.start_at), end: istInput(p.end_at)});
  },
  "prebook-cancel": async (id, ctx) => {
    await api(`/prebookings/${id}/cancel`, {method: "POST"});
    await ctx.finish("Pre-booking cancelled.");
  },
  "link-account": () => open("Link a bank account", `<form class="stack" data-form="link-account">
    <div class="banner">${icon("info")} Demo only. Enter a bank name and the last four digits. We simulate a ₹20,000 balance and never store a full account number.</div>
    ${select("bank", "Bank", ["State Bank of India", "HDFC Bank", "ICICI Bank", "Axis Bank", "Bank of Baroda", "Punjab National Bank"].map(b => [b, b]))}
    ${input("last4", "Last 4 digits of the account", "text", "", 'required inputmode="numeric" pattern="[0-9]{4}" maxlength="4"')}
    ${formButton("Link account")}</form>`),
  qr: async (id) => {
    const b = findBooking(id);
    const image = await api(`/bookings/${id}/pickup-qr`, {blob: true});
    open(`Pickup QR · Booking #${id}`, `<div class="stack"><p>Show this QR at the shop during your booked slot.</p>
      <img class="qr-image" data-qr alt="Booking pickup QR code">
      <p class="muted">Fallback pickup code</p><code class="code">${escape(b.pickup_code)}</code></div>`);
    modalBody.querySelector("[data-qr]").src = objectUrl(image);
  },
  cancel: (id) => {
    const b = findBooking(id);
    open("Cancel booking?", `<form class="stack" data-form="cancel" data-id="${id}">
      <p>${money(b.total)} rent and ${money(b.deposit)} advance will go back to your ${fromWhere(b.payment_method)}.
        ${b.gst ? (state.config.gst_refundable ? `The ${money(b.gst)} GST is refunded too.` : `The ${money(b.gst)} GST is not refunded.`) : ""}</p>${formButton("Cancel & refund", "danger")}</form>`);
  },
  extend: (id) => {
    const b = findBooking(id);
    const base = Date.parse(b.end_at);
    const next = Math.max(base, Date.now()) + 3600_000;
    open("Extend your ride", `<form class="stack" data-form="extend" data-id="${id}">
      <p>Current return <b>${date(b.end_at)} IST</b>. Choose how much longer you need. The extra rent and GST are paid from your ${fromWhere(b.payment_method)}.</p>
      <div class="chips-row" role="group" aria-label="Quick extension">${[1, 2, 4, 8].map(h =>
        `<button type="button" class="btn secondary small" data-bump="${h}">+${h} hour${h > 1 ? "s" : ""}</button>`).join("")}</div>
      ${input("end_at", "New return time (IST)", "datetime-local", istInput(next), "required")}
      <dl class="summary"><div><dt>Extra rent</dt><dd data-extra-rent>—</dd></div><div><dt>Extra GST</dt><dd data-extra-gst>—</dd></div>
      <div class="total"><dt>Pay now</dt><dd data-extra-total>—</dd></div></dl>
      <p class="muted" data-extend-note></p>
      ${formButton("Confirm extension")}</form>`);
    const form = modalBody.querySelector("form");
    const show = () => {
      const end = Date.parse(toInstant(form.elements.end_at.value));
      const hours = Number.isFinite(end) ? hoursBetween(b.start_at, new Date(end).toISOString()) : 0;
      const rent = hours * b.rate - b.total;
      const gst = Math.max(0, gstOf(hours * b.rate) - b.gst);
      const ok = Number.isFinite(end) && end > base && rent > 0;
      form.querySelector("[data-extra-rent]").textContent = ok ? money(rent) : "—";
      form.querySelector("[data-extra-gst]").textContent = ok ? money(gst) : "—";
      form.querySelector("[data-extra-total]").textContent = ok ? money(rent + gst) : "—";
      form.querySelector("[data-extend-note]").textContent = ok ? "" : "Pick a time later than the current return.";
    };
    form.addEventListener("input", show);
    form.querySelectorAll("[data-bump]").forEach(chip => chip.addEventListener("click", () => {
      form.elements.end_at.value = istInput(base + Number(chip.dataset.bump) * 3600_000);
      show();
    }));
    show();
  },
  "pay-penalty": (id) => open("Pay penalty", `<form data-form="pay-penalty" data-id="${id}" class="stack">
    <p>Choose where the amount is debited from.</p>
    ${select("method", "Pay from", [["wallet", "MotoLane wallet"], ["account", state.wallet?.account ? "Linked bank account" : "Linked bank account (link one first)"]])}
    ${formButton("Confirm payment")}</form>`),
  topup: () => open("Add wallet funds", `<form class="stack" data-form="topup">
    <div class="banner">${paymentTitle(state.wallet.mode)}. Use demo funds for this project.</div>
    ${input("amount", "Amount in ₹", "number", "200", 'min="1" max="5000" step=".01" required')}
    ${formButton(state.wallet.mode === "demo" ? "Add demo funds" : "Open Razorpay test checkout")}</form>`),
  recheck: async (id, ctx) => {
    const result = await api(`/wallet/topups/${id}/recheck`, {method: "POST"});
    notice(result.status === "paid" ? "Payment credited." : "This payment is still pending.");
    await ctx.draw();
  },
  verify: startVerification,
};

export const forms = {
  search: async (data, _form, ctx) => {
    if (data.start_at || data.end_at) quoteWindow(data);
    state.search = data;
    await ctx.draw();
  },
  slot: async (data, form) => {
    const model = form.dataset.model;
    const win = quoteWindow(data);
    if (form.dataset.mode === "prebook") {
      await api("/prebookings", {method: "POST", data: {model, ...win}});
      close();
      go("bookings");
      notice("You’re on the pre-booking list. We’ll mark it Ready when a unit frees up.");
      return;
    }
    try {
      const hold = await api("/holds", {method: "POST", data: {model, ...win}});
      draft = {model, win, hold, rate: Number(form.dataset.rate), hours: hoursBetween(win.start_at, win.end_at)};
    } catch (error) {
      if (error.status === 409 && /pre-book/i.test(error.message)) {
        draft = {model, win};
        takenStep();
        return;
      }
      throw error;
    }
    await paymentStep();
  },
  pay: async data => {
    draft.method = data.method;
    advanceStep();
  },
  confirm: async (_data, _form, ctx) => {
    const {hold, win, rate, method} = draft;
    const result = await api("/bookings", {method: "POST", data: {
      ...win, vehicle_id: hold.vehicle_id, hold_id: hold.hold_id, payment_method: method, expected_rate: rate,
    }});
    draft = null;
    close();
    if (location.hash === "#bookings") await ctx.draw(); else go("bookings");
    notice(`Booking #${result.id} confirmed. Your ${money(result.deposit)} advance returns after a safe ride.`);
  },
  "link-account": async (data, _form, ctx) => {
    await api("/bank-account", {method: "POST", data});
    await ctx.finish("Bank account linked.");
  },
  cancel: async (_data, form, ctx) => {
    await api(`/bookings/${form.dataset.id}/cancel`, {method: "POST"});
    await ctx.finish("Booking cancelled. Rent and advance refunded.");
  },
  extend: async (data, form, ctx) => {
    await api(`/bookings/${form.dataset.id}/extend`, {method: "POST", data: {end_at: toInstant(data.end_at)}});
    await ctx.finish("Return time extended.");
  },
  "pay-penalty": async (data, form, ctx) => {
    await api(`/penalties/${form.dataset.id}/pay`, {method: "POST", data: {method: data.method}});
    await ctx.finish("Penalty paid.");
  },
  topup: async (data, form, ctx) => {
    if (form.lastAmount !== data.amount) {
      form.lastAmount = data.amount;
      form.paymentKey = crypto.randomUUID();
    }
    if (state.wallet.mode === "razorpay") await loadCheckout();
    const result = await api("/wallet/topups", {
      method: "POST", data: {amount: amountPaise(data.amount)}, headers: {"Idempotency-Key": form.paymentKey},
    });
    if (result.status === "paid") {
      await ctx.finish("Funds added to your wallet.");
      return;
    }
    close();
    await ctx.draw();
    const checkout = new window.Razorpay({
      key: result.key, order_id: result.order, amount: result.amount,
      currency: "INR", name: "MotoLane", description: "Test wallet top-up",
      handler: async details => {
        try {
          await api(`/wallet/topups/${result.id}/confirm`, {method: "POST", data: details});
          await ctx.finish("Test payment credited.");
        } catch (error) {
          notice(`${error.message} Use Check status in the Wallet to retry.`, true);
        }
      },
    });
    checkout.on("payment.failed", () => notice("The test payment failed. You can try another top-up.", true));
    checkout.open();
  },
  verification: async (_data, form, ctx) => {
    if (!form.clip) throw new Error("Record the face challenge first.");
    const data = new FormData(form);
    data.set("consent", "true");
    data.set("challenge_token", form.challenge);
    data.set("face", form.clip, form.clip.type === "video/mp4" ? "face.mp4" : "face.webm");
    await api("/verification", {method: "POST", data});
    await ctx.finish("Verification sent for review.");
  },
};
