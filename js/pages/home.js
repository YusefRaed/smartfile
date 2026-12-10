import { h, $ } from "../util.js";
import { LIMITS } from "../config.js";
import { initPage } from "../layout.js";

const user = await initPage();
const start = user ? "operations.html" : "register.html";
const startText = user ? "Open Operations" : "Create free account";

const section = (id, cls, ...children) => h("section", { id, class: `section reveal ${cls || ""}` }, ...children);
const heading = (kicker, title, text) => h("div", { class: "section-head" },
  h("span", { class: "kicker" }, kicker), h("h2", null, title), text ? h("p", { class: "lead" }, text) : null);
const feature = (tag, title, text, href) => h("a", { class: "feature", href }, h("span", { class: "chip" }, tag), h("h3", null, title), h("p", null, text));
const step = (n, title, text) => h("div", { class: "step" }, h("span", { class: "step-n" }, n), h("h3", null, title), h("p", null, text));
const shield = (title, text) => h("div", { class: "shield" }, h("span", { class: "tick", "aria-hidden": "true" }, "\u2713"), h("div", null, h("h3", null, title), h("p", null, text)));
const faq = (q, a) => h("details", { class: "faq" }, h("summary", null, q), h("p", null, a));
const plan = (name, price, items, cta, featured) => h("div", { class: `plan ${featured ? "featured" : ""}` },
  featured ? h("span", { class: "plan-tag" }, "Most popular") : null,
  h("h3", null, name), h("div", { class: "plan-price" }, price), h("ul", null, items.map((i) => h("li", null, i))), cta);

const hero = h("section", { class: "hero" },
  h("div", { class: "hero-text" },
    h("span", { class: "kicker" }, "PDF \u00b7 Word \u00b7 Excel \u00b7 OCR"),
    h("h1", null, "Every document tool you need, in one secure place."),
    h("p", { class: "lead" }, "Compress, convert, scan-to-text and edit your files in seconds. Everything runs in your browser, so your originals stay on your device."),
    h("div", { class: "hero-cta" },
      h("a", { class: "btn big", href: start }, startText),
      user ? h("a", { class: "btn big ghost", href: "editor.html" }, "Open PDF Editor") : h("a", { class: "btn big ghost", href: "login.html" }, "Log in"),
      h("a", { class: "btn big ghost", href: "#security" }, "How we protect files")),
    h("ul", { class: "hero-points" }, ["No installs", "Free to start", "Arabic, English, German OCR"].map((t) => h("li", null, t)))),
  h("div", { class: "hero-art", "aria-hidden": "true" },
    h("div", { class: "doc d1" }, h("b", null, "PDF"), h("i"), h("i"), h("i", { class: "short" })),
    h("div", { class: "doc d2" }, h("b", null, "DOCX"), h("i"), h("i", { class: "short" })),
    h("div", { class: "doc d3" }, h("b", null, "XLSX"), h("i"), h("i"), h("i")),
    h("div", { class: "pill p1" }, "12.4 MB \u2192 2.1 MB"),
    h("div", { class: "pill p2" }, "Text recognised")));

const stats = h("section", { class: "stats-strip reveal" },
  [["7", "tools in one app"], ["3", "compression levels"], ["3", "OCR languages"], ["0", "originals uploaded"]].map(([n, t]) =>
    h("div", null, h("strong", null, n), h("span", null, t))));

const features = section("features", "",
  heading("What you can do", "Powerful tools, zero hassle", "Pick an operation, drop your file, and download the result."),
  h("div", { class: "feature-grid" },
    feature("ZIP", "Compress", "Shrink PDF, Word and Excel files with Low, Medium or High compression.", "operations.html"),
    feature("DOC", "Word to PDF", "Turn .docx documents into clean, shareable PDFs.", "operations.html"),
    feature("XLS", "Excel to PDF", "Convert every sheet of a workbook into landscape PDF pages.", "operations.html"),
    feature("JPG", "JPG to PDF", "Turn a photo or scan into a neat A4 PDF page.", "operations.html"),
    feature("W", "PDF to Word", "Get editable Word text from PDFs, scanned pages included.", "operations.html"),
    feature("OCR", "OCR", "Make scanned PDFs searchable in English, Arabic or German.", "operations.html"),
    feature("EDIT", "PDF Editor", "Change, add or erase text directly on the page of a PDF.", "editor.html"),
    feature("ORG", "Page Organizer", "Drag pages into a new order, rotate, duplicate or delete them.", "editor.html"),
    feature("LOG", "History & dashboard", "See every result, download it again and track space saved.", user ? "history.html" : "register.html")));

const how = section("how", "alt",
  heading("How it works", "Three steps, no learning curve"),
  h("div", { class: "steps" },
    step("1", "Choose an operation", "Compress, convert, run OCR or open the PDF Editor."),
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
    plan("Free", "$0", [`Files up to ${LIMITS.free.maxMb} MB`, `History of your last ${LIMITS.free.history} operations`, `OCR up to ${LIMITS.free.ocrPages} pages`, "All tools included"],
      h("a", { class: "btn ghost", href: user ? "operations.html" : "register.html" }, user ? "Use SmartFile" : "Get started")),
    plan("VIP", "from $4.99", [`Files up to ${LIMITS.vip.maxMb} MB`, "Unlimited history", `OCR up to ${LIMITS.vip.ocrPages} pages`, "Priority for future features"],
      h("a", { class: "btn", href: user ? "vip.html" : "register.html" }, user ? "See VIP plans" : "Start free, upgrade later"), true)));

const questions = section("faq", "",
  heading("FAQ", "Quick answers"),
  h("div", { class: "faq-list" },
    faq("Is my file uploaded anywhere?", "Your original file is processed locally in your browser. Only the finished result is saved to your private history so you can download it again."),
    faq("Which files are supported?", "PDF, Word (.docx) and Excel (.xlsx). Each operation shows exactly which formats it accepts."),
    faq("Can I edit text inside a PDF?", "Yes. Open the PDF Editor, click a line of text to change it, add new text anywhere, or erase an area. You can also reorder, rotate and duplicate pages."),
    faq("How do I get VIP or admin access?", "VIP comes from a subscription. Admin accounts are created by the site owner with a private setup key.")));

const cta = section("cta", "cta",
  h("h2", null, "Ready to simplify your documents?"),
  h("p", { class: "lead" }, "Join in seconds. No credit card needed."),
  h("a", { class: "btn big light", href: start }, startText));

$("#app").replaceChildren(hero, stats, features, how, security, levels, plans, questions, cta);

// Reveal sections as they scroll into view.
const items = document.querySelectorAll(".reveal");
if ("IntersectionObserver" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.body.classList.add("js-reveal");
  const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.12 });
  items.forEach((el) => io.observe(el));
}
