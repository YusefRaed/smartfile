import { h, $ } from "./util.js";
import { ROLE_LABEL } from "./config.js";
import { currentUser, logout } from "./auth.js";
import { ensureSeed } from "./domain.js";

function themeToggle() {
  const dark = () => document.documentElement.getAttribute("data-theme") === "dark";
  const btn = h("button", { class: "theme-toggle", type: "button" });
  const paint = () => {
    btn.textContent = dark() ? "\u2600\uFE0F" : "\uD83C\uDF19";
    const label = dark() ? "Switch to light mode" : "Switch to dark mode";
    btn.setAttribute("title", label);
    btn.setAttribute("aria-label", label);
  };
  btn.addEventListener("click", () => {
    const next = dark() ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("sf_theme", next); } catch {}
    paint();
    window.dispatchEvent(new Event("themechange"));
  });
  paint();
  return btn;
}

function renderNav(user) {
  const here = location.pathname.split("/").pop() || "index.html";
  const link = (href, text) => h("a", { href, class: here === href ? "active" : "" }, text);
  const nav = $("#nav");
  nav.replaceChildren(h("a", { class: "brand", href: "index.html" }, h("span", { class: "logo", "aria-hidden": "true" }, "S"), "SmartFile"));
  if (user) {
    nav.append(link("dashboard.html", "Dashboard"), link("operations.html", "Operations"), link("editor.html", "PDF Editor"), link("tools.html", "PDF Tools"), link("history.html", "History"), link("vip.html", "VIP"), link("feedback.html", "Feedback"));
    if (user.role === "admin") nav.append(link("admin.html", "Admin"));
    nav.append(h("span", { class: "spacer" }), h("span", { class: `badge role-${user.role}` }, ROLE_LABEL[user.role]),
      h("span", { class: "muted small hide-mobile" }, user.email),
      h("button", { class: "link", onclick: async () => { await logout(); location.href = "index.html"; } }, "Logout"));
  } else {
    nav.append(h("span", { class: "spacer" }), link("login.html", "Login"), link("register.html", "Register"));
  }
  nav.append(themeToggle());
}

function renderFooter() {
  if (document.querySelector(".site-footer")) return;
  const footer = h("footer", { class: "site-footer" },
    h("div", null, h("strong", null, "SmartFile"), h("span", { class: "muted" }, " - compress, convert, OCR and edit your documents.")),
    h("div", { class: "muted small" }, "Your files are processed in your browser. Web Programming Capstone project."));
  (document.querySelector(".container") || document.body).append(footer);
}

export async function refreshNav() {
  const user = await currentUser();
  renderNav(user);
  renderFooter();
  return user;
}

// access: "public" (anyone), "guest" (logged-in users are sent to the dashboard), "user" (login required)
export async function initPage({ access = "public", roles = null } = {}) {
  await ensureSeed();
  const user = await currentUser();
  const go = (url) => {
    location.replace(url);
    return new Promise(() => {});
  };
  if (access === "user" && !user) await go("login.html?next=" + encodeURIComponent(location.pathname.split("/").pop() + location.search));
  if (access === "guest" && user) await go("dashboard.html");
  if (roles && user && !roles.includes(user.role)) await go("dashboard.html");
  renderNav(user);
  renderFooter();
  return user;
}
