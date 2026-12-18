import { h, $ } from "./util.js";
import { ROLE_LABEL } from "./config.js";
import { currentUser, logout } from "./auth.js";
import { ensureSeed } from "./domain.js";
import { TOOLS, GROUPS } from "./tools.js";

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

const TOOL_PAGES = ["tools.html", "tool.html", "operations.html", "compress.html", "ocr.html", "editor.html"]; // pages that get the "All tools" back link
const TOOLS_ACTIVE = ["tools.html"];
const byId = (id) => TOOLS.find((t) => t.id === id);

// A nav item with a hover menu (opens after a very short hover, or on click/focus/touch). groups: [{ title, color, tools:[tool] }]
function navMenu(label, href, active, groups, { wide = false, footer = null } = {}) {
  const wrap = h("div", { class: `nav-menu ${wide ? "wide" : ""}` });
  const btn = h("a", { href, class: `nav-menu-btn ${active ? "active" : ""}`, "aria-haspopup": "true", "aria-expanded": "false" }, label, h("span", { class: "caret", "aria-hidden": "true" }, "\u25be"));
  const item = (t) => h("a", { href: t.href, role: "menuitem", title: t.text }, h("span", { class: "mi", "aria-hidden": "true" }, t.icon), h("span", null, h("b", null, t.title), wide ? null : h("small", null, t.text)));
  const panel = h("div", { class: "nav-panel", role: "menu" },
    h("div", { class: "nav-cols" }, groups.map((g) => h("div", { class: "nav-col", style: `--accent:${g.color || "var(--primary)"}` }, g.title ? h("h4", null, g.title) : null, g.tools.map(item)))),
    footer ? h("a", { class: "nav-all", href: footer.href }, footer.text) : null);
  let timer;
  const set = (on, delay) => { clearTimeout(timer); timer = setTimeout(() => {
    if (on) document.querySelectorAll(".nav-menu.open").forEach((m) => m !== wrap && m.classList.remove("open"));
    wrap.classList.toggle("open", on); btn.setAttribute("aria-expanded", String(on));
  }, delay); };
  wrap.addEventListener("mouseenter", () => set(true, 90));
  wrap.addEventListener("mouseleave", () => set(false, 180));
  wrap.addEventListener("focusin", () => set(true, 0));
  wrap.addEventListener("focusout", (e) => { if (!wrap.contains(e.relatedTarget)) set(false, 0); });
  wrap.addEventListener("keydown", (e) => { if (e.key === "Escape") { set(false, 0); btn.focus(); } });
  // touch screens have no hover: the first tap opens the menu, the second follows the link
  btn.addEventListener("click", (e) => { if (matchMedia("(hover: none) and (min-width: 1091px)").matches && !wrap.classList.contains("open")) { e.preventDefault(); set(true, 0); } });
  document.addEventListener("click", (e) => { if (!wrap.contains(e.target)) set(false, 0); });
  wrap.append(btn, panel);
  return wrap;
}
const toolsFor = (ids) => ids.map(byId).filter(Boolean);
function renderNav(user) {
  const here = location.pathname.split("/").pop() || "index.html";
  const link = (href, text, on = here === href) => h("a", { href, class: on ? "active" : "" }, text);
  const nav = $("#nav");
  nav.replaceChildren(h("a", { class: "brand", href: "index.html" }, h("span", { class: "logo", "aria-hidden": "true" }, "S"), "SmartFile"));
  nav.classList.remove("menu-open");
  // On phones the links live behind a Menu button instead of a strip you have to scroll sideways.
  const burger = h("button", { type: "button", class: "nav-burger", "aria-label": "Menu", "aria-expanded": "false", onclick: () => { const on = nav.classList.toggle("menu-open"); burger.setAttribute("aria-expanded", String(on)); burger.textContent = on ? "\u2715" : "\u2630"; } }, "\u2630");
  if (user) {
    nav.append(link("dashboard.html", "Dashboard"), navMenu("Tools", "tools.html", TOOLS_ACTIVE.includes(here), GROUPS.map((g) => ({ title: g.title, color: g.color, tools: toolsFor(g.ids) })), { wide: true, footer: { href: "tools.html", text: `Browse all ${TOOLS.length} tools \u2192` } }),
      navMenu("Convert", "operations.html", here === "operations.html", [{ color: GROUPS[0].color, tools: toolsFor(GROUPS[0].ids) }], { footer: { href: "operations.html", text: "Open the Convert page \u2192" } }),
      link("compress.html", "Compress"), link("ocr.html", "OCR"),
      navMenu("PDF Tools", "tool.html", here === "tool.html", [{ color: GROUPS[1].color, tools: toolsFor(["split", "extract_pages", "extract_images", "crop", "numbers", "compare"]) }], { footer: { href: "tool.html", text: "Open PDF Tools \u2192" } }),
      navMenu("PDF Editor", "editor.html", here === "editor.html", [{ color: GROUPS[2].color, tools: toolsFor(["edit_text", "sign", "markup", "watermark", "organize", "merge"]) }], { footer: { href: "editor.html", text: "Open the PDF Editor \u2192" } }), link("history.html", "History"), link("vip.html", "VIP"));
    if (user.role === "admin") nav.append(link("admin.html", "Admin"));
    nav.append(h("span", { class: "spacer" }), h("span", { class: `badge role-${user.role}` }, ROLE_LABEL[user.role]),
      h("span", { class: "muted small hide-mobile" }, user.email),
      h("button", { class: "link", onclick: async () => { await logout(); location.href = "index.html"; } }, "Logout"));
  } else {
    nav.append(h("span", { class: "spacer" }), link("login.html", "Login"), link("register.html", "Register"));
  }
  nav.append(themeToggle(), burger);
}

function renderFooter() {
  if (document.querySelector(".site-footer")) return;
  const footer = h("footer", { class: "site-footer" },
    h("div", null, h("strong", null, "SmartFile"), h("span", { class: "muted" }, " - compress, convert, OCR and edit your documents.")),
    h("div", { class: "muted small" }, "Your files are processed in your browser. ", h("a", { href: "feedback.html" }, "Send feedback"), " - Web Programming Capstone project."));
  (document.querySelector(".container") || document.body).append(footer);
}

export async function refreshNav() {
  const user = await currentUser({ fresh: true }); // a plan may just have changed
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
  const here = location.pathname.split("/").pop();
  if (TOOL_PAGES.includes(here) && here !== "tools.html" && !document.querySelector(".back-link")) $("#app")?.before(h("a", { class: "back-link", href: "tools.html" }, "\u2190 All tools"));
  return user;
}
