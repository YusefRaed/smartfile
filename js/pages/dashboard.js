import { h, $, fmtBytes, fmtDate } from "../util.js";
import { initPage } from "../layout.js";
import { me } from "../auth.js";
import { userStats } from "../stats.js";
import { chartBox, drawChart, opLabel, statCard } from "../ui.js";

const user = await initPage({ access: "user" });
const { limits, subscription } = await me(user);
const stats = await userStats(user);

const lineBox = chartBox();
const pieBox = stats.by_operation.length ? chartBox() : null;
const planHint = subscription
  ? `${subscription.status === "cancelled" ? "Ends" : "Renews manually, expires"} ${fmtDate(subscription.expires_at)}`
  : h("a", { href: "vip.html" }, "Upgrade to VIP");

$("#app").replaceChildren(
  h("h2", null, "Dashboard"),
  h("div", { class: "grid" },
    statCard("Plan", user.role === "admin" ? "Admin" : user.role === "vip" ? "VIP" : "Free", planHint),
    statCard("Max file size", `${limits.max_mb} MB`, limits.history_hours ? `History: last ${limits.history_limit} files, ${limits.history_hours} h` : `History: last ${limits.history_limit} files`),
    statCard("Operations", stats.totals.jobs, `${stats.totals.completed} completed, ${stats.totals.failed} failed`),
    statCard("Space saved", fmtBytes(stats.totals.bytes_saved), `${fmtBytes(stats.totals.bytes_processed)} processed`)),
  h("div", { class: "grid-2" },
    h("div", { class: "card" }, h("h3", null, "Operations, last 14 days"), lineBox),
    h("div", { class: "card" }, h("h3", null, "By operation"),
      pieBox || h("p", { class: "muted" }, "No operations yet. ", h("a", { href: "tools.html" }, "Process your first file"), "."))));

await drawChart(lineBox, "line", stats.per_day.map((d) => d.date.slice(5)), [{ label: "Operations", data: stats.per_day.map((d) => d.count) }]);
if (pieBox) await drawChart(pieBox, "pie", stats.by_operation.map((o) => opLabel(o.operation)), [{ data: stats.by_operation.map((o) => o.count) }]);
