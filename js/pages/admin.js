import { h, $, COLORS, fmtDate, fmtMoney } from "../util.js";
import { CATEGORIES } from "../config.js";
import { initPage } from "../layout.js";
import { adminStats, listAudit, listUsers, updateUser } from "../adminService.js";
import { TRANSITIONS, deleteFeedback, listFeedback, updateFeedback } from "../feedback.js";
import { alertBox, badge, chartBox, drawChart, listView, opLabel, select, statCard } from "../ui.js";

const me = await initPage({ access: "user", roles: ["admin"] });
const cell = (id, label, control) => h("div", null, h("label", { for: id }, label), control);
const head = (cols) => h("thead", null, h("tr", null, cols.map((t) => h("th", null, t))));
const tableCard = (cols, rows) => h("div", { class: "card table-wrap" }, h("table", null, head(cols), h("tbody", null, rows)));

// ---------- Overview ----------
async function overview() {
  const s = await adminStats(me);
  const draws = [];
  const chartCard = (title, type, labels, data, options = {}) => {
    const box = chartBox();
    const empty = type === "pie" && !data.some(Boolean);
    if (!empty) draws.push(() => drawChart(box, type, labels, [{ label: title, data, ...options }]));
    return h("div", { class: "card" }, h("h3", null, title), empty ? h("p", { class: "muted" }, "No data yet.") : box);
  };
  const days = (rows) => rows.map((d) => d.date.slice(5));
  const el = h("div", null,
    h("div", { class: "grid" },
      statCard("Users", s.totals.users),
      statCard("Active VIP subscriptions", s.totals.active_subscriptions),
      statCard("Operations", s.totals.jobs, s.totals.success_rate === null ? "" : `${s.totals.success_rate}% successful`),
      statCard("Revenue (demo)", fmtMoney(s.totals.revenue_cents)),
      statCard("Open feedback", s.totals.open_feedback)),
    h("div", { class: "grid-2" },
      chartCard("New users, last 14 days", "bar", days(s.signups_per_day), s.signups_per_day.map((d) => d.count), { label: "Signups", backgroundColor: COLORS[1] }),
      chartCard("Operations, last 14 days", "line", days(s.jobs_per_day), s.jobs_per_day.map((d) => d.count), { label: "Operations" }),
      chartCard("Operations by type", "pie", s.jobs_by_operation.map((o) => opLabel(o.operation)), s.jobs_by_operation.map((o) => o.count)),
      chartCard("Users by role", "pie", s.users_by_role.map((r) => r.role), s.users_by_role.map((r) => r.count)),
      chartCard("Feedback by status", "pie", s.feedback_by_status.map((r) => r.status), s.feedback_by_status.map((r) => r.count))));
  return { el, mounted: () => Promise.all(draws.map((d) => d())) };
}

// ---------- Feedback ----------
function feedbackRow(item, reload) {
  const error = h("div");
  const note = h("textarea", { rows: 2, maxlength: 1000, placeholder: "Internal note", "aria-label": "Admin note", value: item.admin_note || "" });
  const patch = async (body) => {
    try { await updateFeedback(me, item.id, body); reload(); } catch (e) { error.replaceChildren(alertBox("error", e.message)); }
  };
  const statusSelect = h("select", { "aria-label": "Change status", value: "", onchange: (e) => e.target.value && patch({ status: e.target.value }) },
    h("option", { value: "" }, "Change to..."), TRANSITIONS[item.status].map((s) => h("option", { value: s }, s)));
  return h("tr", null,
    h("td", null, fmtDate(item.created_at), h("div", { class: "muted small" }, item.user_email)),
    h("td", null, item.category),
    h("td", { class: "msg" }, item.message),
    h("td", null, badge(item.status, item.status), statusSelect, item.resolved_by ? h("div", { class: "muted small" }, `by ${item.resolved_by}`) : null),
    h("td", null, note,
      h("button", { class: "small sec", onclick: () => patch({ admin_note: note.value }) }, "Save note"), " ",
      h("button", { class: "small danger", onclick: () => confirm("Delete this feedback?") && deleteFeedback(me, item.id).then(reload).catch((e) => error.replaceChildren(alertBox("error", e.message))) }, "Delete"),
      error));
}

function feedbackTab() {
  const f = { q: "", category: "", status: "open", sort: "newest" };
  const list = listView({
    empty: "No feedback found.",
    fetch: (page) => listFeedback(me, { ...f, page, perPage: 10 }),
    table: (items, reload) => tableCard(["Date / user", "Category", "Message", "Status", "Notes"], items.map((i) => feedbackRow(i, reload))),
  });
  const on = (key) => (e) => { f[key] = e.target.value; list.filtersChanged(); };
  return { el: h("div", null,
    h("div", { class: "card filters" }, h("div", { class: "row" },
      cell("fq", "Search", h("input", { id: "fq", placeholder: "message or user email", oninput: on("q") })),
      cell("fc", "Category", select("fc", { "": "All", ...CATEGORIES }, "", on("category"))),
      cell("fs", "Status", select("fs", { "": "All", open: "Open", in_progress: "In progress", resolved: "Resolved" }, "open", on("status"))),
      cell("fo", "Sort", select("fo", { newest: "Newest", oldest: "Oldest" }, "newest", on("sort"))))),
    list.el) };
}

// ---------- Users ----------
function usersTab() {
  const f = { q: "", role: "", active: "" };
  const msg = h("div");
  const list = listView({
    empty: "No users found.",
    fetch: (page) => listUsers(me, { ...f, page, perPage: 10 }),
    table: (items, reload) => {
      const update = async (u, body) => {
        try { await updateUser(me, u.id, body); msg.replaceChildren(alertBox("info", `Updated ${u.email}.`)); } catch (e) { msg.replaceChildren(alertBox("error", e.message)); }
        reload();
      };
      return tableCard(["Email", "Role", "Account", "Joined", "Last login", ""], items.map((u) => h("tr", null,
        h("td", null, u.email),
        h("td", null, badge(`role-${u.role}`, u.role)),
        h("td", null, badge(u.is_active ? "completed" : "failed", u.is_active ? "active" : "disabled")),
        h("td", null, fmtDate(u.created_at)),
        h("td", null, fmtDate(u.last_login_at)),
        h("td", null, u.id === me.id ? h("span", { class: "muted small" }, "you") : [
          u.role === "admin"
            ? h("button", { class: "link", onclick: () => update(u, { role: "user" }) }, "Remove admin")
            : h("button", { class: "link", onclick: () => confirm(`Make ${u.email} an admin?`) && update(u, { role: "admin" }) }, "Make admin"),
          " ",
          h("button", { class: "link", onclick: () => update(u, { is_active: !u.is_active }) }, u.is_active ? "Disable" : "Enable"),
        ]))));
    },
  });
  const on = (key) => (e) => { f[key] = e.target.value; list.filtersChanged(); };
  return { el: h("div", null,
    h("div", { class: "card filters" }, h("div", { class: "row" },
      cell("uq", "Search email", h("input", { id: "uq", oninput: on("q") })),
      cell("ur", "Role", select("ur", { "": "All", user: "User", vip: "VIP", admin: "Admin" }, "", on("role"))),
      cell("ua", "Account", select("ua", { "": "All", true: "Active", false: "Disabled" }, "", on("active"))))),
    msg, list.el) };
}

// ---------- Audit log ----------
function auditTab() {
  const f = { q: "" };
  const list = listView({
    empty: "No entries.",
    fetch: (page) => listAudit(me, { ...f, page }),
    table: (items) => tableCard(["Time", "Actor", "Action", "Target", "Detail"], items.map((r) => h("tr", null,
      h("td", null, fmtDate(r.created_at)), h("td", null, r.actor_email || "-"), h("td", null, r.action),
      h("td", null, r.target_type ? `${r.target_type} #${r.target_id ?? ""}` : "-"), h("td", { class: "msg" }, r.detail)))),
  });
  return { el: h("div", null,
    h("div", { class: "card filters" }, h("label", { for: "aq" }, "Search action or user"),
      h("input", { id: "aq", placeholder: "e.g. role_change", oninput: (e) => { f.q = e.target.value; list.filtersChanged(); } })),
    list.el) };
}

// ---------- Tabs ----------
const tabs = { overview: ["Overview", overview], feedback: ["Feedback", feedbackTab], users: ["Users", usersTab], audit: ["Audit log", auditTab] };
const tabBar = h("div", { class: "tabs" });
const panel = h("div");
let current = null;

async function show(key) {
  current = key;
  tabBar.replaceChildren(...Object.entries(tabs).map(([k, [label]]) => h("button", { class: k === key ? "on" : "", onclick: () => show(k) }, label)));
  panel.replaceChildren(h("p", { class: "muted" }, "Loading..."));
  try {
    const { el, mounted } = await tabs[key][1]();
    if (current !== key) return;
    panel.replaceChildren(el);
    await mounted?.();
  } catch (e) {
    if (current === key) panel.replaceChildren(alertBox("error", e.message));
  }
}

$("#app").replaceChildren(h("h2", null, "Admin"), tabBar, panel);
await show("overview");
