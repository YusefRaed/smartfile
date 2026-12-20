import { h, $, fmtDate, fmtMoney } from "../util.js";
import { LIMITS, EDITOR } from "../config.js";
import { initPage, refreshNav } from "../layout.js";
import { cancelSubscription, checkout, listPlans, subscriptionInfo } from "../billing.js";
import { alertBox, badge } from "../ui.js";

const user = await initPage({ access: "user" });
const plans = await listPlans();
const msg = h("div");
const body = h("div");
const say = (kind, text) => msg.replaceChildren(alertBox(kind, text));

async function act(fn, ok) {
  body.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await fn();
    say("success", ok);
    await refreshNav();
  } catch (e) {
    say("error", e.message);
  }
  await render();
}

const tick = (t) => h("li", null, h("span", { class: "tick", "aria-hidden": "true" }, "\u2713"), t);
const F = LIMITS.free, V = LIMITS.vip;
const freeFeatures = [`Files up to ${F.maxMb} MB`, `History: your last ${F.history} files, deleted after ${F.historyHours} hours`, `Batch up to ${F.batch} files at once`, `OCR up to ${F.ocrPages} pages`, "All conversions, compress, merge, split, crop, number, compare", `PDF Editor: organize pages, merge, watermark, add text, edit ${EDITOR.freeChars} characters of text`];
const vipFeatures = [`Files up to ${V.maxMb} MB`, `History: your last ${V.history} files, no auto-delete`, `Batch up to ${V.batch} files at once`, `OCR up to ${V.ocrPages} pages`, "Everything in Free", "Full PDF Editor: draw & sign, highlight, underline, strike out, erase area, delete picture", "Unlimited text editing and find & replace"];

function freeCard(sub) {
  return h("div", { class: "price-card" },
    sub ? null : h("span", { class: "price-tag current" }, "Your plan"),
    h("h3", null, "Free"), h("p", { class: "price" }, "$0", h("small", null, " forever")),
    h("p", { class: "muted" }, "Everything you need for everyday documents."),
    h("ul", null, freeFeatures.map(tick)),
    h("a", { class: "btn price-btn", href: "tools.html" }, "Start for free"));
}
function vipCard(p, sub, all) {
  const yearly = p.duration_days >= 300, perMonth = p.price_cents / (p.duration_days / 30);
  const monthly = all.find((x) => x.duration_days < 300), save = yearly && monthly ? Math.round((1 - p.price_cents / (monthly.price_cents * (p.duration_days / 30))) * 100) : 0;
  return h("div", { class: `price-card vip ${yearly ? "best" : ""}` },
    yearly ? h("span", { class: "price-tag" }, save > 0 ? `Best value: save ${save}%` : "Best value") : null,
    h("h3", null, p.name), h("p", { class: "price" }, fmtMoney(p.price_cents, p.currency), h("small", null, yearly ? " / year" : " / month")),
    h("p", { class: "muted" }, yearly ? `Only ${fmtMoney(Math.round(perMonth), p.currency)} a month, ${p.duration_days} days of access.` : `${p.duration_days} days of access, cancel any time.`),
    h("ul", null, vipFeatures.map(tick)),
    h("button", { class: "price-btn", disabled: user.role === "admin", onclick: () => act(() => checkout(user, p.code), "VIP activated. History now keeps your last 50 files.") }, `${sub ? "Extend" : "Subscribe"} (demo payment)`));
}

async function render() {
  const { subscription: sub, payments } = await subscriptionInfo(user);
  body.replaceChildren(
    sub ? h("div", { class: "card" },
      badge("role-vip", `VIP ${sub.status}`),
      h("p", null, `${sub.plan?.name}: ${sub.status === "cancelled" ? "cancelled, access ends" : "active until"} `, h("strong", null, fmtDate(sub.expires_at)), "."),
      sub.status === "active" ? h("button", { class: "danger", onclick: () => confirm("Cancel your subscription? VIP stays active until it expires.") && act(() => cancelSubscription(user), "Subscription cancelled. VIP stays active until it expires.") }, "Cancel subscription") : null) : null,
    h("div", { class: "pricing" }, freeCard(sub), ...plans.map((p) => vipCard(p, sub, plans))),
    h("p", { class: "muted small" }, "Demo mode: no real charge is made."),
    payments.length ? h("div", { class: "card table-wrap" }, h("h3", null, "Payments"), h("table", null,
      h("thead", null, h("tr", null, ["Date", "Amount", "Status", "Reference"].map((t) => h("th", null, t)))),
      h("tbody", null, payments.map((p) => h("tr", null,
        h("td", null, fmtDate(p.created_at)), h("td", null, fmtMoney(p.amount_cents, p.currency)),
        h("td", null, badge(p.status === "succeeded" ? "completed" : "failed", p.status)), h("td", null, p.provider_ref)))))) : null);
}

$("#app").replaceChildren(h("h2", null, "VIP subscription"), msg, body);
await render();
