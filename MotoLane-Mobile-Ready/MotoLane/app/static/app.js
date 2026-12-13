import {
  api, button, cleanupDialog, close, empty, escape, formButton, go, icon, input, modal,
  notice, open, refreshUser, setToken, showPage, state,
} from "./ui.js";
import * as customer from "./customer.js";
import * as staff from "./staff.js";
import * as extra from "./extra.js";

const roles = {
  guest: [["browse", "Browse rides", customer.browse]],
  customer: [
    ["browse", "Browse rides", customer.browse], ["bookings", "My bookings", customer.bookings],
    ["wallet", "Wallet", customer.wallet], ["support", "Complaints", extra.support], ["verification", "Verification", customer.verification],
  ],
  shopkeeper: [
    ["dashboard", "Dashboard", extra.dashboard], ["fleet", "My fleet", staff.fleet], ["shop-bookings", "Bookings", staff.bookings],
    ["penalties", "Penalties", extra.penalties], ["maintenance", "Maintenance", extra.maintenance],
    ["support", "Complaints", extra.tickets],
  ],
  admin: [
    ["dashboard", "Dashboard", extra.dashboard], ["accounts", "Accounts", staff.accounts], ["reviews", "Verifications", staff.reviews],
    ["fleet", "Vehicles", staff.fleet], ["shop-bookings", "Bookings", staff.bookings],
    ["payments", "Payments", staff.payments], ["refunds", "Refunds", extra.refunds], ["penalties", "Penalties", extra.penalties],
    ["maintenance", "Maintenance", extra.maintenance], ["support", "Complaints", extra.tickets],
    ["audit", "Audit log", extra.auditLog],
  ],
};
const demoEmails = {
  customer: "rider@motolane.test", shopkeeper: "shop@motolane.test", admin: "admin@motolane.test",
};
let drawCount = 0;
let context;

function pages() {
  return roles[state.user?.role || "guest"];
}

function brand(home) {
  return `<a class="brand" href="#${home}"><span class="brand-mark">${icon("logo")}</span>MotoLane</a>`;
}

function chrome(route) {
  const links = pages();
  const brandLink = brand(links[0][0]);
  document.querySelector("#top").innerHTML = `<div class="container nav-inner">${brandLink}
    <nav class="nav-links${links.length > 6 ? " dense" : ""}" aria-label="Main navigation">${links.map(([path, name]) =>
      `<a class="nav-link" href="#${path}" ${path === route ? 'aria-current="page"' : ""}>${name}</a>`
    ).join("")}</nav>
    <div class="nav-actions">${state.user ?
      `<span class="user-label">${icon("user")}${escape(state.user.name)}</span>${button("Sign out", "signout", "", "ghost")}` :
      `${button("Sign in", "login", "", "ghost")}${button("Create account", "register", "", "")}`}
    </div></div>`;
  document.querySelector("#foot").innerHTML = `<div class="container split">${brandLink}
    <div class="actions">${state.user?.role === "customer" ? '<a href="#support">Complaints &amp; help</a>' : ""}
    ${!state.user || state.user.role === "customer" ? '<a href="#browse" data-action="explore-how">How it works</a>' : ""}
    <a href="/docs" target="_blank" rel="noopener">API docs</a></div></div>`;
}

async function draw() {
  const request = ++drawCount;
  const wanted = location.hash.slice(1);
  const [route, _label, render] = pages().find(([name]) => name === wanted) || pages()[0];
  if (state.route !== route) {
    showPage('<div class="loading" role="status">Loading…</div>');
    state.route = route;
    window.scrollTo(0, 0);
  }
  chrome(route);
  try {
    const markup = await render();
    if (request === drawCount) {
      showPage(markup);
      reveal();
    }
  } catch (error) {
    if (request !== drawCount) return;
    if (error.status === 401 && state.user) {
      setToken("");
      state.user = null;
      notice(error.message, true);
      await draw();
    } else {
      showPage(empty("This page couldn’t load", escape(error.message), button("Try again", "refresh")));
    }
  }
}

// Journey stages fade in and the timeline line fills as the visitor scrolls down.
let revealer;
function reveal() {
  revealer?.disconnect();
  const stages = [...document.querySelectorAll(".stage")];
  const line = document.querySelector(".timeline");
  if (!stages.length || !("IntersectionObserver" in window)) return;
  stages.forEach(stage => stage.classList.add("pending"));
  revealer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) entry.target.classList.remove("pending");
    const seen = stages.filter(stage => !stage.classList.contains("pending")).length;
    line?.style.setProperty("--progress", `${Math.min(100, (seen / stages.length) * 100)}%`);
  }, {threshold: 0.35});
  stages.forEach(stage => revealer.observe(stage));
}

function login() {
  const demo = state.config.demo_accounts ? `<div class="demo-accounts">
    <p class="muted">Try a demo account</p><div class="actions">
    ${button("Customer", "demo", "customer", "secondary small")}
    ${button("Shopkeeper", "demo", "shopkeeper", "secondary small")}
    ${button("Admin", "demo", "admin", "secondary small")}</div></div>` : "";
  open("Sign in to MotoLane", `<form data-form="login" class="stack">
    ${input("email", "Email", "email", "", 'required maxlength="254" autocomplete="email"')}
    ${input("password", "Password", "password", "", 'required maxlength="128" autocomplete="current-password"')}
    ${formButton("Sign in")}
    <div class="split"><span class="muted">New customer?</span>${button("Create account", "register", "", "ghost small")}</div>
    ${demo}</form>`);
}

function register() {
  open("Create a customer account", `<form data-form="register" class="stack">
    ${input("name", "Full name", "text", "", 'required minlength="2" maxlength="80" autocomplete="name"')}
    ${input("email", "Email", "email", "", 'required maxlength="254" autocomplete="email"')}
    ${input("password", "Password", "password", "", 'required minlength="10" maxlength="128" autocomplete="new-password"')}
    <p class="muted">Use at least 10 characters.</p>
    ${formButton("Create account")}</form>`);
}

async function authenticate(method, data) {
  const {token} = await api(`/auth/${method}`, {method: "POST", data});
  setToken(token);
  try {
    await refreshUser();
  } catch (error) {
    setToken("");
    throw error;
  }
  const pending = state.afterLogin;
  state.afterLogin = null;
  close();
  if (state.user.role !== "customer") {
    const fallback = pages()[0][0];
    go(fallback);
    if (location.hash === `#${fallback}` && state.route === fallback) await draw();
  } else {
    await draw();
    if (pending) await customer.bookDialog(pending, login);
  }
  notice(`Signed in as ${state.user.name}.`);
}

const actions = {
  ...customer.actions,
  ...staff.actions,
  ...extra.actions,
  close,
  login,
  register,
  demo: demoRole => authenticate("login", {email: demoEmails[demoRole], password: "RideDemo123!"}),
  signout: async () => {
    try {
      await api("/auth/logout", {method: "POST"});
    } catch (error) {
      if (error.status !== 401) throw error;
    }
    setToken("");
    state.user = null;
    state.bookings = [];
    state.wallet = null;
    state.reviews = [];
    go("browse");
    await draw();
    notice("Signed out.");
  },
  refresh: draw,
};
const forms = {
  ...customer.forms, ...staff.forms, ...extra.forms,
  login: data => authenticate("login", data),
  register: data => authenticate("register", data),
};
context = {
  draw, login,
  finish: async message => {
    close();
    await draw();
    notice(message);
  },
};

document.addEventListener("click", async event => {
  const element = event.target.closest("[data-action]");
  const act = actions[element?.dataset.action];
  if (!act || element.disabled) return;
  if (element.tagName !== "A") event.preventDefault();
  const isButton = element instanceof HTMLButtonElement;
  if (isButton) element.disabled = true;
  try {
    await act(element.dataset.value, context);
  } catch (error) {
    let errorNode = element.closest("form")?.querySelector("[data-error]");
    if (errorNode) {
      errorNode.hidden = false;
      errorNode.textContent = error.message;
    } else {
      notice(error.message, true);
    }
  } finally {
    if (isButton) element.disabled = false;
  }
});

document.addEventListener("submit", async event => {
  const form = event.target;
  const handle = forms[form.dataset.form];
  if (!handle) return;
  event.preventDefault();
  if (form.busy) return;
  const data = Object.fromEntries(new FormData(form));
  const button = form.querySelector('button[type="submit"]');
  const errorNode = form.querySelector("[data-error]");
  if (errorNode) errorNode.hidden = true;
  form.busy = true;
  button.disabled = true;
  try {
    await handle(data, form, context);
  } catch (error) {
    if (errorNode) {
      errorNode.textContent = error.message;
      errorNode.hidden = false;
    } else {
      notice(error.message, true);
    }
  } finally {
    form.busy = false;
    button.disabled = false;
  }
});

modal.addEventListener("close", () => { if (!modal.open) cleanupDialog(); });
window.addEventListener("hashchange", () => { close(); void draw(); });

async function bootstrap() {
  const [config, account] = await Promise.allSettled([api("/config"), refreshUser()]);
  if (config.status === "fulfilled") state.config = config.value;
  if (account.status === "rejected") {
    if (account.reason.status === 401) setToken("");
    else notice("Couldn’t restore your session. Refresh to retry.", true);
  }
  await draw();
}

// Keep "My bookings" live so a rider sees the pickup OTP the moment the shop scans the QR.
setInterval(() => {
  if (state.route === "bookings" && !modal.open && !document.hidden) void draw();
}, 7000);

void bootstrap();
