export const state = {
  token: sessionStorage.getItem("motolane-session") || "",
  user: null,
  config: {},
  route: "",
  search: {location: "", start_at: "", end_at: ""},
  filter: "",
  vehicles: [],
  bookings: [],
};

export const modal = document.querySelector("#modal");
export const modalBody = document.querySelector("#dialog-body");
const page = document.querySelector("#page");
const toast = document.querySelector("#toast");
const resources = [];
let toastTimer;

export function escape(text = "") {
  return String(text ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

export const icon = name =>
  `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;

const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const dates = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});
export const money = paise => rupees.format(paise / 100);
export const date = value => value ? dates.format(new Date(value)) : "—";
export const toInstant = value => value ? new Date(`${value}+05:30`).toISOString() : "";
export const istInput = value => new Date(new Date(value).getTime() + 330 * 60_000).toISOString().slice(0, 16);
export const futureInput = (hours = 0) =>
  istInput(Math.ceil((Date.now() + hours * 3600_000) / 900_000) * 900_000);
export const titleCase = value => value ? value[0].toUpperCase() + value.slice(1) : "";

export const photos = {
  activa: "Honda Activa 6G", pulsar: "Bajaj Pulsar 150", hunter: "Royal Enfield Hunter 350", splendor: "Hero Splendor Plus",
  shine: "Honda Shine 125", raider: "TVS Raider 125", fzs: "Yamaha FZ-S FI", jupiter: "TVS Jupiter 110",
  access: "Suzuki Access 125", ntorq: "TVS NTorq 125",
};
export const photoUrl = (photo, kind = "bike") => {
  const slug = photo in photos ? photo : kind === "scooter" ? "activa" : "pulsar";
  return `/static/img/${slug}.webp`;
};
export const gstOf = rent => Math.floor((rent * (state.config.gst_percent ?? 0) + 50) / 100);

export function status(value) {
  const good = ["confirmed", "enabled", "available", "approved", "completed", "paid", "ready", "converted", "resolved", "done"];
  const warn = ["active", "pending", "waiting", "open", "in_review", "in_progress"];
  const bad = ["paused", "disabled", "cancelled", "rejected", "missed", "expired", "waived"];
  const flavor = good.includes(value) ? "good" : warn.includes(value) ? "warn" : bad.includes(value) ? "bad" : "";
  return `<span class="pill ${flavor}">${escape(titleCase(String(value).replace("_", " ")))}</span>`;
}

export function heading(title, subtitle = "", buttons = "") {
  return `<div class="page-head"><div><h1 class="page-title">${title}</h1>${subtitle ? `<p>${subtitle}</p>` : ""}
    </div><div class="actions">${buttons}</div></div>`;
}

export function empty(title, details, button = "") {
  return `<div class="empty"><h3>${title}</h3><p>${details}</p>${button}</div>`;
}

export function table(columns, rows, description = "Records") {
  const columnsHtml = columns.map(name => `<th scope="col">${name}</th>`).join("");
  const rowsHtml = rows.map(cells => `<tr>${cells.map(value => `<td>${value}</td>`).join("")}</tr>`).join("");
  return `<div class="table-wrap" role="region" aria-label="${escape(description)}" tabindex="0">
    <table aria-label="${escape(description)}"><thead><tr>${columnsHtml}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
}

export function formButton(text, style = "") {
  return `<p class="dialog-error" data-error role="alert" hidden></p><button class="btn ${style}" type="submit">${text}</button>`;
}

export function button(text, action, data = "", style = "secondary") {
  return `<button type="button" class="btn ${style}" data-action="${action}" data-value="${escape(data)}">${text}</button>`;
}

export function setToken(token) {
  state.token = token;
  if (token) sessionStorage.setItem("motolane-session", token);
  else sessionStorage.removeItem("motolane-session");
}

export async function api(path, {method = "GET", data, headers, blob = false} = {}) {
  const options = {method, headers: new Headers(headers)};
  if (state.token) options.headers.set("Authorization", `Bearer ${state.token}`);
  if (data instanceof FormData) {
    options.body = data;
  } else if (data !== undefined) {
    options.headers.set("Content-Type", "application/json");
    options.body = JSON.stringify(data);
  }
  const response = await fetch(`/api${path}`, options);
  if (!response.ok) {
    let message = "Something went wrong. Try again.";
    try {
      const {detail} = await response.json();
      if (typeof detail === "string") message = detail;
      if (Array.isArray(detail)) {
        const item = detail[0];
        if (item) message = `${String(item.loc.at(-1)).replaceAll("_", " ")}: ${item.msg}`;
      }
    } catch {
      // An intermediary might return a non-JSON error.
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return blob ? response.blob() : response.json();
}

export function notice(message, error = false) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toast.classList.toggle("error", error);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4800);
}

export function onClose(cleanup) {
  resources.push(cleanup);
}

export function cleanupDialog() {
  resources.splice(0).forEach(cleanup => cleanup());
}

export function open(title, content, wide = false) {
  cleanupDialog();
  document.querySelector("#modal-title").textContent = title;
  modalBody.innerHTML = content;
  modal.classList.toggle("wide", wide);
  if (!modal.open) modal.showModal();
  modalBody.querySelector("input")?.focus();
}

export function close() {
  if (modal.open) modal.close();
  cleanupDialog();
}

export function objectUrl(file) {
  const url = URL.createObjectURL(file);
  onClose(() => URL.revokeObjectURL(url));
  return url;
}

export function go(route) {
  if (location.hash === `#${route}`) return;
  location.hash = route;
}

export function showPage(content) {
  page.innerHTML = content;
}

export async function refreshUser() {
  state.user = state.token ? await api("/me") : null;
}

export function selectOptions(options, value) {
  return options.map(([key, label]) =>
    `<option value="${escape(key)}"${key === value ? " selected" : ""}>${escape(label)}</option>`
  ).join("");
}

export function input(name, label, type = "text", value = "", attrs = "") {
  return `<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${escape(value)}" ${attrs}></label>`;
}

export function select(name, label, options, value) {
  return `<label class="field"><span>${label}</span><select name="${name}">${selectOptions(options, value)}</select></label>`;
}

export function amountPaise(value) {
  if (!/^\d+(\.\d{1,2})?$/.test(String(value))) throw new Error("Use an amount with at most two decimal places.");
  const [whole, fraction = ""] = String(value).split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
