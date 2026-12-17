import { h, $, fmtBytes, fmtDate, saveBlob } from "../util.js";
import { OPS } from "../config.js";
import { initPage } from "../layout.js";
import { me } from "../auth.js";
import { deleteJob, downloadJob, listJobs } from "../jobs.js";
import { alertBox, badge, listView, opLabel, select } from "../ui.js";
import { timeLeft } from "../historyRules.js";

const user = await initPage({ access: "user" });
const { limits } = await me(user);
const f = { q: "", operation: "", status: "", sort: "newest", date_from: "", date_to: "" };
const msg = h("div");
const say = (text) => msg.replaceChildren(alertBox("info", text));

const list = listView({
  empty: "Nothing found.",
  fetch: (page) => listJobs(user, { ...f, page, perPage: 10 }),
  table: (items, reload) => h("div", { class: "table-wrap card" }, h("table", null,
    h("thead", null, h("tr", null, ["Date", "File", "Operation", "Size", "Status", ""].map((t) => h("th", null, t)))),
    h("tbody", null, items.map((j) => h("tr", null,
      h("td", null, fmtDate(j.created_at)),
      h("td", null, j.file_name || "(deleted)"),
      h("td", null, opLabel(j.operation),
        j.options.level ? h("div", { class: "muted small" }, `level: ${j.options.level}`) : null,
        j.options.language ? h("div", { class: "muted small" }, `language: ${j.options.language}`) : null),
      h("td", null, fmtBytes(j.input_size), j.output_size !== null ? ` \u2192 ${fmtBytes(j.output_size)}` : ""),
      h("td", null, badge(j.status, j.status), j.error_message ? h("div", { class: "muted small" }, j.error_message) : null),
      h("td", null,
        j.status === "completed" ? (j.file_available
          ? [h("button", { class: "link", onclick: () => downloadJob(user, j.id).then(({ blob, name }) => saveBlob(blob, name)).catch((e) => say(e.message)) }, "Download"),
            timeLeft(j.created_at, limits.history_hours) ? h("div", { class: "muted small expiry" }, `Deleted in ${timeLeft(j.created_at, limits.history_hours)}`) : null]
          : h("span", { class: "muted small" }, "file deleted")) : null,
        " ",
        h("button", { class: "link", onclick: async () => {
          if (!confirm("Delete this item and its file?")) return;
          try { await deleteJob(user, j.id); say("Item deleted."); reload(); } catch (e) { say(e.message); }
        } }, "Delete"))))))),
});

const on = (key) => (e) => { f[key] = e.target.value; list.filtersChanged(); };
const cell = (id, label, control) => h("div", null, h("label", { for: id }, label), control);

$("#app").replaceChildren(
  h("h2", null, "History"),
  limits.history_hours
    ? h("div", { class: "card history-banner" },
      h("div", null, h("strong", null, "Free plan: your last ", String(limits.history_limit), " files are kept for ", String(limits.history_hours), " hours"),
        h("p", { class: "muted small" }, "After that they are deleted automatically from our servers. Download what you need now, or keep up to 50 files with VIP.")),
      h("a", { class: "btn", href: "vip.html" }, "Keep up to 50 files with VIP"))
    : h("p", { class: "muted" }, `Your last ${limits.history_limit} files are kept. Older files are replaced automatically.`),
  h("div", { class: "card filters" }, h("div", { class: "row" },
    cell("q", "Search file name", h("input", { id: "q", placeholder: "e.g. report", oninput: on("q") })),
    cell("operation", "Operation", select("operation", { "": "All", ...Object.fromEntries(Object.entries(OPS).map(([k, v]) => [k, v.label])) }, "", on("operation"))),
    cell("status", "Status", select("status", { "": "All", completed: "Completed", failed: "Failed" }, "", on("status"))),
    cell("sort", "Sort", select("sort", { newest: "Newest", oldest: "Oldest", largest: "Largest", smallest: "Smallest" }, "newest", on("sort"))),
    cell("from", "From", h("input", { id: "from", type: "date", oninput: on("date_from") })),
    cell("to", "To", h("input", { id: "to", type: "date", oninput: on("date_to") })))),
  msg, list.el);
