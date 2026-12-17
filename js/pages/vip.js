import { h, $, fmtDate, fmtMoney } from "../util.js";
import { LIMITS } from "../config.js";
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

async function render() {
  const { subscription: sub, payments } = await subscriptionInfo(user);
  body.replaceChildren(
    sub ? h("div", { class: "card" },
      badge("role-vip", `VIP ${sub.status}`),
      h("p", null, `${sub.plan?.name}: ${sub.status === "cancelled" ? "cancelled, access ends" : "active until"} `, h("strong", null, fmtDate(sub.expires_at)), "."),
      sub.status === "active" ? h("button", { class: "danger", onclick: () => confirm("Cancel your subscription? VIP stays active until it expires.") && act(() => cancelSubscription(user), "Subscription cancelled. VIP stays active until it expires.") }, "Cancel subscription") : null) : null,
    h("p", { class: "muted" }, `Free: your last ${LIMITS.free.history} files are kept for ${LIMITS.free.historyHours} hours, ${LIMITS.free.maxMb} MB files, OCR up to ${LIMITS.free.ocrPages} pages. VIP: your last ${LIMITS.vip.history} files are kept in History, ${LIMITS.vip.maxMb} MB files, OCR up to ${LIMITS.vip.ocrPages} pages, and future premium features.`),
    h("div", { class: "grid" }, plans.map((p) => h("div", { class: "card" },
      h("h3", null, p.name),
      h("p", { class: "stat-value" }, fmtMoney(p.price_cents, p.currency)),
      h("p", { class: "muted" }, `${p.duration_days} days of access`),
      h("button", { disabled: user.role === "admin", onclick: () => act(() => checkout(user, p.code), "VIP activated. History now keeps your last 50 files.") }, `${sub ? "Extend" : "Subscribe"} (demo payment)`)))),
    h("p", { class: "muted small" }, "Demo mode: no real charge is made."),
    payments.length ? h("div", { class: "card table-wrap" }, h("h3", null, "Payments"), h("table", null,
      h("thead", null, h("tr", null, ["Date", "Amount", "Status", "Reference"].map((t) => h("th", null, t)))),
      h("tbody", null, payments.map((p) => h("tr", null,
        h("td", null, fmtDate(p.created_at)), h("td", null, fmtMoney(p.amount_cents, p.currency)),
        h("td", null, badge(p.status === "succeeded" ? "completed" : "failed", p.status)), h("td", null, p.provider_ref)))))) : null);
}

$("#app").replaceChildren(h("h2", null, "VIP subscription"), msg, body);
await render();
