// Complaints & disputes, inspection photos, maintenance, admin dashboard and audit trail.
import {
  amountPaise, api, button, date, empty, escape, formButton, heading, icon, input, modalBody, money,
  objectUrl, open, select, state, status, table, titleCase,
} from "./ui.js";

const small = "secondary small";
const kinds = {complaint: "Complaint", damage_dispute: "Damage dispute", fuel_claim: "Fuel claim"};
const fuelLevels = [["", "Not recorded"], ["empty", "Empty"], ["quarter", "¼ tank"], ["half", "½ tank"],
  ["three-quarter", "¾ tank"], ["full", "Full"]];
const kindOptions = Object.entries(kinds);
const isStaff = () => state.user?.role !== "customer";

/* ---------- shared helpers ---------- */

async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("That photo couldn’t be read.")), "image/jpeg", 0.8));
}

function ticketCard(t, staffView) {
  const who = staffView ? `${escape(t.customer)} · ` : "";
  const refund = t.refund ? `<div class="banner">${icon("check")} ${money(t.refund)} credited to the rider’s wallet.</div>` : "";
  const reply = t.response ? `<div class="reply"><b>${staffView ? "Your reply" : "Reply"}</b><p>${escape(t.response)}</p></div>` : "";
  const act = staffView && !["resolved", "rejected"].includes(t.status) ? button("Review", "ticket-review", t.id, "small") : "";
  return `<article class="card ticket"><div class="split"><span class="pill kind-${t.kind}">${kinds[t.kind]}</span>${status(t.status)}</div>
    <h3>${escape(t.subject)}</h3>
    <p class="muted">${who}${t.booking_id ? `Booking #${t.booking_id} · ${escape(t.vehicle || "")} · ` : ""}${date(t.created_at)} IST</p>
    <p>${escape(t.message)}</p>${reply}${refund}${act ? `<div class="actions">${act}</div>` : ""}</article>`;
}

/* ---------- customer: help centre ---------- */

export async function support() {
  const {policy, items} = await api("/tickets");
  state.tickets = items;
  return heading("Complaints & help", "Report a problem with a ride, dispute a repair charge, or claim fuel you paid for.",
      button(`${icon("plus")} Register a complaint`, "ticket-new", "", ""))
    + `<div class="banner policy">${icon("info")}<span><b>Fuel policy.</b> ${escape(policy)}</span></div>`
    + (items.length ? `<div class="booking-list section">${items.map(t => ticketCard(t, false)).join("")}</div>` :
      empty("Nothing reported", "If something goes wrong with a ride, tell us here and we’ll reply on this page."));
}

async function newTicket(bookingId = "") {
  const bookings = await api("/bookings");
  const options = [["", "Not about a booking"], ...bookings.map(b => [String(b.id), `#${b.id} · ${b.vehicle} · ${titleCase(b.status)}`])];
  open("New request", `<form class="stack" data-form="ticket">
    ${select("kind", "What is this about?", kindOptions.map(([k, v]) => [k, v]), bookingId ? "complaint" : "complaint")}
    ${select("booking_id", "Booking", options, String(bookingId))}
    ${input("subject", "Short summary", "text", "", 'required minlength="3" maxlength="120"')}
    <label class="field"><span>What happened?</span><textarea name="message" required minlength="3" maxlength="600"></textarea></label>
    <p class="muted">Damage disputes need a booking with a repair deduction. Fuel claims open after the return.</p>
    ${formButton("Send request")}</form>`);
}

/* ---------- staff & admin: review requests ---------- */

export async function tickets() {
  const items = await api("/staff/tickets");
  state.tickets = items;
  const open_ = items.filter(t => ["open", "in_review"].includes(t.status));
  return heading("Complaints & disputes", "Reply to riders, settle damage disputes and fuel claims.")
    + `<div class="grid-3"><div class="card stat"><p>Needs a reply</p><div>${open_.length}</div></div>
      <div class="card stat"><p>Resolved</p><div>${items.filter(t => t.status === "resolved").length}</div></div>
      <div class="card stat"><p>Refunded</p><div>${money(items.reduce((s, t) => s + t.refund, 0))}</div></div></div>`
    + (items.length ? `<div class="booking-list section">${items.map(t => ticketCard(t, true)).join("")}</div>` :
      empty("No requests", "Complaints, disputes and fuel claims from riders appear here."));
}

function reviewTicket(id) {
  const t = state.tickets.find(item => item.id === Number(id));
  if (!t) throw new Error("Refresh the page and try again.");
  const cap = t.kind === "damage_dispute" ? t.damage_charge : t.kind === "fuel_claim" ? 50000 : state.user.role === "admin" ? t.total : 0;
  open(`Review: ${t.subject}`, `<form class="stack" data-form="ticket-decision" data-id="${t.id}">
    <div class="banner"><b>${kinds[t.kind]}</b> from ${escape(t.customer)}<br>${escape(t.message)}
      ${t.kind === "damage_dispute" ? `<br><small>Repair deducted: ${money(t.damage_charge)}${t.damage_note ? ` (${escape(t.damage_note)})` : ""}. Check the pickup and return photos.</small>` : ""}</div>
    ${select("status", "Decision", [["in_review", "Mark as in review"], ["resolved", "Resolve"], ["rejected", "Reject"]], "resolved")}
    <label class="field"><span>Reply to the rider</span><textarea name="response" maxlength="600"></textarea></label>
    ${cap ? input("refund", `Refund to wallet in ₹ (up to ${money(cap)})`, "number", "", `min="0" step=".01" max="${cap / 100}"`) :
      `<p class="muted">Refunds for general complaints are handled by an administrator.</p>`}
    ${formButton("Save decision")}</form>`);
}

/* ---------- inspection photos ---------- */

export async function photosDialog(id, stage = "pickup") {
  const staffView = isStaff();
  const list = await api(staffView ? `/staff/bookings/${id}/photos` : `/bookings/${id}/photos`);
  const form = staffView ? `<form class="stack photo-form" data-form="photo" data-id="${id}">
    <div class="grid-2">${select("stage", "Stage", [["pickup", "At pickup"], ["return", "At return"]], stage)}
    ${select("fuel", "Fuel level", fuelLevels, "")}</div>
    ${input("note", "Note (scratches, dents, odometer…)", "text", "", 'maxlength="200"')}
    ${input("photo", "Photo", "file", "", 'accept="image/jpeg,image/png" required')}
    <small class="muted">Return photos can be added once the return is recorded. Up to six per stage.</small>
    ${formButton(`${icon("camera")} Add photo`)}</form>` : "";
  const shots = list.map(p => `<figure class="shot"><img data-photo="${p.id}" alt="${p.stage} photo">
    <figcaption><b>${titleCase(p.stage)}</b>${p.fuel ? ` · fuel ${escape(p.fuel.replace("-", " "))}` : ""}<small>${escape(p.note || "")} ${date(p.created_at)}</small></figcaption></figure>`).join("");
  open(`Condition photos · Booking #${id}`, `<div class="stack">${shots ? `<div class="gallery">${shots}</div>` :
    `<p class="muted">No photos yet. ${staffView ? "Take them at handover and again at return so any damage is easy to settle." : "The shop adds photos at pickup and return."}</p>`}${form}</div>`, true);
  modalBody.querySelectorAll("img[data-photo]").forEach(async img => {
    try { img.src = objectUrl(await api(staffView ? `/staff/photos/${img.dataset.photo}` : `/photos/${img.dataset.photo}`, {blob: true})); }
    catch { img.alt = "Photo unavailable"; }
  });
}

/* ---------- maintenance ---------- */

let vehicles = [];
let records = [];

export async function maintenance() {
  [records, vehicles] = await Promise.all([api("/staff/maintenance"), api("/staff/vehicles")]);
  const rows = records.map(m => [
    `<strong>${escape(m.vehicle)}</strong><small>${escape(m.registration)}${state.user.role === "admin" ? ` · ${escape(m.shop)}` : ""}</small>`,
    escape(m.issue), status(m.status), m.cost ? money(m.cost) : "—", date(m.updated_at),
    m.status === "done" ? "" : button("Update", "maint-update", m.id, small),
  ]);
  const log = state.user.role === "shopkeeper" ? button(`${icon("plus")} Log an issue`, "maint-new", "", "") : "";
  const openCount = records.filter(m => m.status !== "done").length;
  return heading("Maintenance", state.user.role === "admin" ? "Repairs and servicing across all shops." :
      "A vehicle with an open issue is paused for bookings until you mark it done.", log)
    + `<div class="grid-3"><div class="card stat"><p>Open issues</p><div>${openCount}</div></div>
      <div class="card stat"><p>Completed</p><div>${records.length - openCount}</div></div>
      <div class="card stat"><p>Total spent</p><div>${money(records.reduce((s, m) => s + m.cost, 0))}</div></div></div>`
    + `<section class="section">${rows.length ? table(["Vehicle", "Issue", "Status", "Cost", "Updated (IST)", ""], rows, "Maintenance records") :
      empty("No maintenance logged", "Log servicing or repairs so they show up for the admin too.")}</section>`;
}

/* ---------- admin dashboard & audit ---------- */

function bars(daily) {
  const max = Math.max(1, ...daily.map(d => d.total));
  return `<div class="bars" role="img" aria-label="Booking value per day, last 14 days">${daily.map(d =>
    `<div class="bar" title="${d.day}: ${money(d.total)}"><i style="--h:${Math.round(d.total / max * 100)}%"></i><span>${d.day.slice(8)}</span></div>`).join("")}</div>`;
}

const kpi = (label, value, hint = "", tone = "") => `<div class="card stat glossy ${tone}"><p>${label}</p><div>${value}</div>${hint ? `<small>${hint}</small>` : ""}</div>`;
const attention = items => `<div class="todo-row">${items.map(([route, n, text, shown]) =>
  `<a class="todo${n ? " hot" : ""}" href="#${route}"><b>${shown ?? n}</b><span>${text}</span></a>`).join("")}</div>`;
const rowList = (items, empty_) => items.length ? `<ul class="row-list">${items.join("")}</ul>` : `<p class="muted">${empty_}</p>`;

export async function dashboard() {
  return state.user.role === "admin" ? adminBoard() : shopBoard();
}

async function shopBoard() {
  const d = await api("/staff/dashboard");
  const upcoming = d.upcoming.map(u => `<li><div><b>${escape(u.vehicle)}</b><small>${escape(u.customer)} · booking #${u.id}</small></div><span>${date(u.start_at)}</span></li>`);
  const returns = d.returns.map(r => {
    const late = Date.parse(r.end_at) < Date.now();
    return `<li><div><b>${escape(r.vehicle)}</b><small>${escape(r.customer)} · booking #${r.id}</small></div>
      <span class="${late ? "late" : ""}">${late ? "Overdue · " : "Due "}${date(r.end_at)}</span></li>`;
  });
  const top = d.top.map(t => [escape(t.name), t.trips, money(t.revenue)]);
  return heading("Shop dashboard", "What is happening at your counter today.",
      `${button(`${icon("qr")} Scan pickup QR`, "pickup", "", "")}<a class="btn secondary" href="#shop-bookings">All bookings</a>`)
    + attention([["shop-bookings", d.overdue, "rentals overdue for return"], ["shop-bookings", d.pickups_24h, "pickups in the next 24 hours"],
        ["support", d.open_tickets, "complaints to answer"], ["maintenance", d.open_maintenance, "vehicles under repair"]])
    + `<div class="grid-3 section">${kpi("Earned today", money(d.earn_today), "rent from bookings made today")}
      ${kpi("Last 7 days", money(d.earn_7d))}${kpi("All time", money(d.earn_total))}
      ${kpi("On the road now", d.active, d.overdue ? `${d.overdue} overdue` : "none overdue")}
      ${kpi("Fleet", `${d.fleet.total - d.fleet.paused}/${d.fleet.total}`, `${d.fleet.paused} paused`)}
      ${kpi("Penalties pending", money(d.penalties_pending), "waiting for riders to pay")}</div>
    <div class="grid-2 section"><section class="card"><h2>Bookings, last 14 days</h2>${bars(d.daily)}</section>
      <section class="card"><h2>Pickups coming up</h2>${rowList(upcoming, "No upcoming pickups.")}
        <h2 class="gap">Returns due</h2>${rowList(returns, "Nothing is out on rent.")}</section></div>
    <section class="section"><div class="section-head"><h2>Best earners</h2></div>
      ${top.length ? table(["Model", "Bookings", "Rent earned"], top, "Best earning vehicles") : empty("No bookings yet", "Your best earning models appear after the first booking.")}</section>`;
}

function donut(parts) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  let at = 0;
  const stops = parts.map(p => { const from = at; at += p.value / total * 100; return `${p.color} ${from}% ${at}%`; });
  return `<div class="donut" style="background:conic-gradient(${stops.join(",")})" role="img" aria-label="${parts.map(p => `${p.label} ${p.value}`).join(", ")}"><span>${total === 1 && !parts.some(p => p.value) ? 0 : total}</span></div>
    <ul class="legend">${parts.map(p => `<li><i style="background:${p.color}"></i>${p.label}<b>${p.value}</b></li>`).join("")}</ul>`;
}

async function adminBoard() {
  const a = await api("/admin/analytics");
  const statuses = Object.entries(a.bookings).map(([k, n]) => `<li>${status(k)}<b>${n}</b></li>`).join("");
  const free = Math.max(0, a.fleet.available - a.fleet.on_road);
  const kinds_ = a.by_kind.map(k => `<li><span>${titleCase(k.kind)}s</span><b>${money(k.revenue)}</b><small>${k.trips} bookings</small></li>`);
  const shops = a.top_shops.map(t => [escape(t.name), t.trips, money(t.revenue)]);
  const models = a.top_models.map(m => [escape(m.name), m.trips, money(m.revenue)]);
  const recent = a.recent.map(r => `<li><div><b>${escape(r.action)}</b><small>${escape(r.actor)} ${escape(r.detail)}</small></div><span>${date(r.created_at)}</span></li>`);
  return heading("Admin dashboard", "Money, fleet and everything waiting for you.", `<a class="btn secondary" href="#audit">Audit log</a>`)
    + attention([["reviews", a.pending_verifications, "licence checks waiting"], ["support", a.open_tickets, "complaints to answer"],
        ["maintenance", a.open_maintenance, "vehicles under repair"], ["penalties", a.penalties_pending, "penalties unpaid", money(a.penalties_pending)]])
    + `<div class="grid-4 section">${kpi("Booking revenue", money(a.revenue_total), "rent, before GST")}
      ${kpi("GST collected", money(a.gst_collected), state.config.gst_refundable ? "refunded on cancellation" : "kept on cancellation")}
      ${kpi("Refunds paid out", money(a.refunds_total), `<a href="#refunds">Open refunds</a>`)}
      ${kpi("Advances held", money(a.advances_held), "refundable, with live bookings")}
      ${kpi("Penalties collected", money(a.penalties_paid), `${money(a.penalties_pending)} unpaid`)}
      ${kpi("Repairs deducted", money(a.repairs_deducted), "taken from advances")}
      ${kpi("Maintenance spend", money(a.maintenance_cost))}
      ${kpi("Riders", a.customers, `${a.new_customers} joined in 14 days · ${a.shops} shops`)}</div>
    <div class="grid-3 wide-first section"><section class="card"><h2>Booking value, last 14 days</h2>${bars(a.daily)}</section>
      <section class="card"><h2>Fleet right now</h2>${donut([
        {label: "On the road", value: a.fleet.on_road, color: "#0f4a37"}, {label: "Free", value: free, color: "#8fdc74"},
        {label: "Paused", value: a.fleet.total - a.fleet.available, color: "#e3b9a2"}])}</section></div>
    <div class="grid-3 section"><section class="card"><h2>Bookings by status</h2><ul class="status-list">${statuses || '<li class="muted">No bookings yet.</li>'}</ul></section>
      <section class="card"><h2>Bikes vs scooters</h2><ul class="split-list">${kinds_.join("") || '<li class="muted">No bookings yet.</li>'}</ul></section>
      <section class="card"><h2>Latest activity</h2>${rowList(recent, "Nothing logged yet.")}</section></div>
    <div class="grid-2 section"><div><div class="section-head"><h2>Top models</h2></div>
      ${models.length ? table(["Model", "Bookings", "Revenue"], models, "Top models") : empty("No bookings yet", "Revenue by model appears after the first booking.")}</div>
      <div><div class="section-head"><h2>Top shops</h2></div>
      ${shops.length ? table(["Shop", "Bookings", "Revenue"], shops, "Top shops") : empty("No bookings yet", "Shop earnings appear after the first booking.")}</div></div>`;
}

/* ---------- penalties (admin can waive) ---------- */

export async function penalties() {
  const items = await api("/staff/penalties");
  const admin = state.user.role === "admin";
  const sum = key => items.filter(p => p.status === key).reduce((t, p) => t + p.amount, 0);
  const rows = items.map(p => [
    `<strong>${escape(p.reason)}</strong><small>${escape(p.vehicle)} · #${p.booking_id}</small>`,
    escape(p.customer), money(p.amount), status(p.status), date(p.created_at),
    admin && p.status === "pending" ? button("Waive", "penalty-waive", p.id, small) : "",
  ]);
  return heading("Penalties", admin ? "Review every penalty. Waive one if it was added in error." : "Late-return charges and other penalties on your rentals.",
      admin ? `<a class="btn secondary" href="#shop-bookings">Add a penalty from a booking</a>` : "")
    + `<div class="grid-3"><div class="card stat"><p>Unpaid</p><div>${money(sum("pending"))}</div></div>
      <div class="card stat"><p>Paid</p><div>${money(sum("paid"))}</div></div><div class="card stat"><p>Waived</p><div>${money(sum("waived"))}</div></div></div>`
    + `<section class="section">${rows.length ? table(["Reason", "Customer", "Amount", "Status", "Created (IST)", ""], rows, "Penalties") :
      empty("No penalties yet", "Penalties can be added from an active or completed booking.")}</section>`;
}

/* ---------- refunds (admin) ---------- */

let refundBookings = [];

export async function refunds() {
  const data = await api("/admin/refunds");
  refundBookings = data.bookings;
  const auto = data.automatic.map(r => [escape(r.customer), titleCase(r.kind.replace("_", " ")), r.source, r.booking_id ? `#${r.booking_id}` : "—",
    `<span class="money-plus">+${money(r.amount)}</span>`, date(r.created_at)]);
  const manual = data.manual.map(m => [escape(m.customer), `#${m.booking_id}`, escape(m.reason), escape(m.admin),
    `<span class="money-plus">+${money(m.amount)}</span>`, date(m.created_at)]);
  const total = data.automatic.reduce((s, r) => s + r.amount, 0) + data.manual.reduce((s, m) => s + m.amount, 0);
  return heading("Refunds", "Every refund that went back to a rider, and a way to issue one yourself.",
      button(`${icon("plus")} Issue a refund`, "refund-new", "", ""))
    + `<div class="grid-3"><div class="card stat"><p>Refunded in total</p><div>${money(total)}</div></div>
      <div class="card stat"><p>Issued by admins</p><div>${data.manual.length}</div></div>
      <div class="card stat"><p>Automatic refunds</p><div>${data.automatic.length}</div></div></div>
      <div class="banner policy section">${icon("info")}<span>Cancellations refund the rent and advance automatically${state.config.gst_refundable ? ", including GST" : ". GST is kept"}.
      Use <b>Issue a refund</b> for goodwill or to settle a complaint. It is credited to the rider’s wallet and logged.</span></div>`
    + `<section class="section"><div class="section-head"><h2>Issued by admins</h2></div>${manual.length ?
      table(["Customer", "Booking", "Reason", "By", "Amount", "Date (IST)"], manual, "Manual refunds") : empty("None yet", "Refunds you issue appear here.")}</section>`
    + `<section class="section"><div class="section-head"><h2>Automatic refunds</h2></div>${auto.length ?
      table(["Customer", "Type", "Paid back to", "Booking", "Amount", "Date (IST)"], auto, "Automatic refunds") : empty("None yet", "Cancellations and returned advances appear here.")}</section>`;
}

export async function auditLog() {
  const rows = (await api("/admin/audit")).map(r => [date(r.created_at), escape(r.actor), `<code>${escape(r.action)}</code>`, escape(r.detail)]);
  return heading("Audit log", "Who did what: returns, refunds, penalties, reviews and account changes. Newest first, last 300 entries.")
    + (rows.length ? table(["When (IST)", "Who", "Action", "Details"], rows, "Audit log") : empty("Nothing logged yet", "Actions by staff and admins are recorded here."));
}

/* ---------- actions & forms ---------- */

export const actions = {
  "penalty-waive": id => open("Waive this penalty?", `<form class="stack" data-form="penalty-waive" data-id="${id}">
    <p>The rider will no longer be asked to pay it. This is recorded in the audit log.</p>${formButton("Waive penalty")}</form>`),
  "refund-new": () => open("Issue a refund", `<form class="stack" data-form="refund-new">
    ${select("booking_id", "Booking", refundBookings.map(b => [String(b.id), `#${b.id} · ${b.vehicle} · ${b.customer} · ${titleCase(b.status)}`]))}
    ${input("amount", "Amount in ₹", "number", "", 'required min="1" step=".01"')}
    ${input("reason", "Reason", "text", "", 'required minlength="3" maxlength="200" placeholder="e.g. Scooter broke down mid-ride"')}
    <p class="muted">Credited to the rider’s wallet. It cannot exceed the booking’s rent, GST and advance.</p>
    ${formButton("Issue refund")}</form>`),
  "ticket-new": id => newTicket(id),
  "ticket-review": reviewTicket,
  photos: id => photosDialog(id),
  "maint-new": () => open("Log a maintenance issue", `<form class="stack" data-form="maint-new">
    ${select("vehicle_id", "Vehicle", vehicles.map(v => [String(v.id), `${v.name} · ${v.registration}`]))}
    ${input("issue", "What needs fixing?", "text", "", 'required minlength="3" maxlength="200" placeholder="e.g. Brake pads worn"')}
    <p class="muted">The vehicle is paused for new bookings until the issue is marked done.</p>
    ${formButton("Log issue")}</form>`),
  "maint-update": id => {
    const m = records.find(item => item.id === Number(id));
    open(`Update: ${m.vehicle}`, `<form class="stack" data-form="maint-update" data-id="${id}">
      <p>${escape(m.issue)}</p>
      ${select("status", "Status", [["open", "Open"], ["in_progress", "In progress"], ["done", "Done: vehicle available again"]], m.status)}
      ${input("cost", "Cost so far in ₹", "number", m.cost / 100, 'min="0" max="100000" step=".01"')}
      ${formButton("Save")}</form>`);
  },
};

export const forms = {
  "penalty-waive": async (_d, form, ctx) => {
    await api(`/admin/penalties/${form.dataset.id}/waive`, {method: "POST"});
    await ctx.finish("Penalty waived.");
  },
  "refund-new": async (d, _f, ctx) => {
    await api("/admin/refunds", {method: "POST", data: {booking_id: Number(d.booking_id), amount: amountPaise(d.amount), reason: d.reason}});
    await ctx.finish("Refund credited to the rider’s wallet.");
  },
  ticket: async (d, _f, ctx) => {
    await api("/tickets", {method: "POST", data: {kind: d.kind, booking_id: d.booking_id ? Number(d.booking_id) : null, subject: d.subject, message: d.message}});
    await ctx.finish("Request sent. We’ll reply on the Help page.");
  },
  "ticket-decision": async (d, form, ctx) => {
    await api(`/staff/tickets/${form.dataset.id}/decision`, {method: "POST",
      data: {status: d.status, response: d.response || "", refund: d.refund ? amountPaise(d.refund) : 0}});
    await ctx.finish("Decision saved.");
  },
  photo: async (d, form, ctx) => {
    const file = form.elements.photo.files[0];
    if (!file) throw new Error("Choose a photo.");
    const body = new FormData();
    body.set("stage", d.stage);
    body.set("fuel", d.fuel || "");
    body.set("note", d.note || "");
    body.set("photo", await shrink(file), "photo.jpg");
    await api(`/staff/bookings/${form.dataset.id}/photos`, {method: "POST", data: body});
    await photosDialog(form.dataset.id, d.stage);
  },
  "maint-new": async (d, _f, ctx) => {
    await api("/staff/maintenance", {method: "POST", data: {vehicle_id: Number(d.vehicle_id), issue: d.issue}});
    await ctx.finish("Issue logged. The vehicle is paused for bookings.");
  },
  "maint-update": async (d, form, ctx) => {
    await api(`/staff/maintenance/${form.dataset.id}`, {method: "PATCH", data: {status: d.status, cost: d.cost ? amountPaise(d.cost) : 0}});
    await ctx.finish("Maintenance updated.");
  },
};
