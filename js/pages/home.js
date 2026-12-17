import { h, $ } from "../util.js";
import { LIMITS } from "../config.js";
import { initPage } from "../layout.js";
import { TOOLS } from "../tools.js";
import { toolPicker } from "../toolPicker.js";

const user = await initPage();
const start = user ? "tools.html" : "register.html";
const startText = user ? "Browse all tools" : "Create free account";

const section = (id, cls, ...children) => h("section", { id, class: `section reveal ${cls || ""}` }, ...children);
const heading = (kicker, title, text) => h("div", { class: "section-head" },
  h("span", { class: "kicker" }, kicker), h("h2", null, title), text ? h("p", { class: "lead" }, text) : null);
const feature = (t) => h("a", { class: "feature", href: t.href, "data-id": t.id },
  h("span", { class: "feature-icon", "aria-hidden": "true" }, t.icon),
  h("span", { class: "feature-copy" }, h("h3", null, t.title), h("p", null, t.text)));
const step = (n, title, text) => h("div", { class: "step" }, h("span", { class: "step-n" }, n), h("h3", null, title), h("p", null, text));
const shield = (title, text) => h("div", { class: "shield" }, h("span", { class: "tick", "aria-hidden": "true" }, "\u2713"), h("div", null, h("h3", null, title), h("p", null, text)));
const faq = (q, a) => h("details", { class: "faq" }, h("summary", null, q), h("p", null, a));
const plan = (name, price, items, cta, featured) => h("div", { class: `plan ${featured ? "featured" : ""}` },
  featured ? h("span", { class: "plan-tag" }, "Most popular") : null,
  h("h3", null, name), h("div", { class: "plan-price" }, price), h("ul", null, items.map((i) => h("li", null, i))), cta);

const hero = h("section", { class: "hero hero-compact" },
  h("div", { class: "hero-text" },
    h("span", { class: "kicker" }, "PDF \u00b7 Word \u00b7 Excel \u00b7 OCR"),
    h("h1", null, "Every document tool you need, all in one place."),
    h("p", { class: "lead" }, "Compress, convert, scan-to-text and edit your files in seconds. Everything runs in your browser, so your originals stay on your device."),
    h("div", { class: "hero-cta" },
      h("a", { class: "btn big", href: start }, startText),
      user ? h("a", { class: "btn big ghost", href: "#features" }, "Search tools") : h("a", { class: "btn big ghost", href: "login.html" }, "Log in"),
      h("a", { class: "btn big ghost", href: "#security" }, "How we protect files")),
    h("ul", { class: "hero-points" }, ["No installs", "Free to start", "Arabic, English, German OCR"].map((t) => h("li", null, t)))),
  h("div", { class: "hero-art", "aria-hidden": "true" },
    h("div", { class: "doc d1" }, h("b", null, "PDF"), h("i"), h("i"), h("i", { class: "short" })),
    h("div", { class: "doc d2" }, h("b", null, "DOCX"), h("i"), h("i", { class: "short" })),
    h("div", { class: "doc d3" }, h("b", null, "XLSX"), h("i"), h("i"), h("i")),
    h("div", { class: "pill p1" }, "12.4 MB \u2192 2.1 MB"),
    h("div", { class: "pill p2" }, "Text recognised")));

const stats = h("section", { class: "stats-strip reveal" },
  [[String(TOOLS.length), "tools in one app"], ["3", "compression levels"], ["3", "OCR languages"], ["0", "originals uploaded"]].map(([n, t]) =>
    h("div", null, h("strong", null, n), h("span", null, t))));

// ----- tools: the same picker as the Tools page -----
const features = section("features", "",
  heading("What you can do", "What do you want to do?", "Search, pick a group, or drop a file and we will suggest a tool."),
  toolPicker());

const how = section("how", "alt",
  heading("How it works", "Three steps, no learning curve"),
  h("div", { class: "steps" },
    step("1", "Choose what to do", "Search for it, click a tile, or drop a file and let SmartFile suggest."),
    step("2", "Drop your file", "Processing starts in your browser with a live progress bar."),
    step("3", "Download the result", "Your finished file is saved to your history for later.")));

const security = section("security", "security",
  h("div", { class: "security-top" },
    h("span", { class: "lock", "aria-hidden": "true" }, "\ud83d\udd12"),
    h("div", null,
      h("span", { class: "kicker light" }, "Security"),
      h("h2", null, "SmartFile is secure for your work files."),
      h("p", { class: "lead" }, "Your documents can be confidential, so protection is built into every layer of the app, not added at the end."))),
  h("div", { class: "shield-grid" },
    shield("Processed on your device", "Compression, conversion, OCR and editing run in your browser. Your original file is never uploaded to our server."),
    shield("Private, per-user storage", "Results are saved only to your own history. The server checks ownership on every download, so nobody else can open your files."),
    shield("Hashed passwords", "Passwords are protected with bcrypt and are never stored or sent back in readable form."),
    shield("Signed, expiring sessions", "Short-lived JWT access tokens plus revocable refresh sessions. Logging out ends the session on the server."),
    shield("Role-based access control", "Free, VIP and Admin roles are enforced by the server, not just hidden in the interface."),
    shield("Hardened server", "Security headers and a strict content policy, rate limiting against brute force, input validation and CORS control."),
    shield("You stay in control", "Delete any item from your history at any time and its stored file is removed. Free-plan results expire automatically."),
    shield("Audit trail", "Sign-ins and sensitive actions are recorded so administrators can detect misuse.")));

const levels = section("levels", "",
  heading("Compression", "Pick the balance that suits you", "Three levels, from near-original quality to the smallest possible file."),
  h("div", { class: "level-grid" },
    [["Low", "Best quality", "Gentle image optimisation. Ideal for contracts and print."], ["Medium", "Balanced", "A great mix of quality and size for everyday sharing."], ["High", "Smallest file", "Maximum reduction for email attachments and uploads."]].map(([n, t, d], i) =>
      h("div", { class: "level" }, h("div", { class: "level-bar" }, h("span", { style: `width:${[80, 55, 30][i]}%` })), h("h3", null, n), h("strong", null, t), h("p", null, d)))));

const plans = section("plans", "alt",
  heading("Plans", "Free to start, VIP when you need more"),
  h("div", { class: "plan-grid" },
    plan("Free", "$0", [`Files up to ${LIMITS.free.maxMb} MB`, `History: last ${LIMITS.free.history} files, kept ${LIMITS.free.historyHours} hours`, `OCR up to ${LIMITS.free.ocrPages} pages`, "All tools included"],
      h("a", { class: "btn ghost", href: user ? "tools.html" : "register.html" }, user ? "Use SmartFile" : "Get started")),
    plan("VIP", "from $4.99", [`Files up to ${LIMITS.vip.maxMb} MB`, `History: last ${LIMITS.vip.history} files`, `OCR up to ${LIMITS.vip.ocrPages} pages`, "Priority for future features"],
      h("a", { class: "btn", href: user ? "vip.html" : "register.html" }, user ? "See VIP plans" : "Start free, upgrade later"), true)));

const questions = section("faq", "",
  heading("FAQ", "Quick answers"),
  h("div", { class: "faq-list" },
    faq("Is my file uploaded anywhere?", "Your original file is processed locally in your browser. Only the finished result is saved to your private history so you can download it again."),
    faq("Which files are supported?", "PDF, Word (.docx) and Excel (.xlsx). Each operation shows exactly which formats it accepts."),
    faq("Can I edit a PDF?", "Yes. Change, add or erase text, draw a signature, highlight or underline, delete pictures, add a watermark, merge several PDFs and reorder, rotate or delete pages. Your edits are auto-saved in this browser until you download."),
    faq("How do I get VIP or admin access?", "VIP comes from a subscription. Admin accounts are created by the site owner with a private setup key.")));

const cta = section("cta", "cta",
  h("h2", null, "Ready to simplify your documents?"),
  h("p", { class: "lead" }, "Join in seconds. No credit card needed."),
  h("a", { class: "btn big light", href: start }, startText));

$("#app").replaceChildren(hero, features, security, how, levels, plans, questions, cta);

// Reveal sections as they scroll into view.
const items = document.querySelectorAll(".reveal");
if ("IntersectionObserver" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.body.classList.add("js-reveal");
  const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.12 });
  items.forEach((el) => io.observe(el));
}
