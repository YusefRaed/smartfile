import { COLORS, debounce, h, loadScript } from "./util.js";
import { OPS } from "./config.js";

export const opLabel = (key) => OPS[key]?.label ?? key;
export const alertBox = (kind, text) => (text ? h("p", { class: `alert ${kind}` }, text) : null);
export const badge = (kind, text) => h("span", { class: `badge ${kind || ""}` }, text);
export const statCard = (label, value, hint) =>
  h("div", { class: "card stat" }, h("div", { class: "muted" }, label), h("div", { class: "stat-value" }, value), hint ? h("div", { class: "muted small" }, hint) : null);

export function pager(data, onPage) {
  if (!data || data.total === 0) return h("div");
  // The API returns totalPages; accept pages too for compatibility.
  const pages = data.pages ?? data.totalPages ?? 1;
  return h("div", { class: "pager" },
    h("button", { class: "sec", disabled: data.page <= 1, onclick: () => onPage(data.page - 1) }, "Previous"),
    h("span", null, `Page ${data.page} of ${Math.max(pages, 1)} (${data.total} total)`),
    h("button", { class: "sec", disabled: data.page >= pages, onclick: () => onPage(data.page + 1) }, "Next"));
}

export const field = (label, control, id) => [h("label", { for: id }, label), control];
export const select = (id, options, value, onchange) =>
  h("select", { id, value, onchange }, Object.entries(options).map(([k, v]) => h("option", { value: k }, v)));

// A table with search/filter/pagination. fetch(page) -> {items,page,pages,total}; table(items, reload) -> element.
export function listView({ fetch, table, empty = "Nothing found." }) {
  const box = h("div", null, h("p", { class: "muted" }, "Loading..."));
  let page = 1;
  let seq = 0;
  async function load() {
    const mine = ++seq;
    let data = null, error = "";
    try {
      data = await fetch(page);
      page = data.page;
    } catch (e) {
      error = e.message;
    }
    if (mine !== seq) return;
    box.replaceChildren(
      alertBox("error", error),
      data && data.items.length === 0 ? h("p", { class: "card muted" }, empty) : null,
      data && data.items.length ? table(data.items, load) : null,
      data ? pager(data, (p) => { page = p; load(); }) : null);
  }
  const later = debounce(load, 250);
  load();
  return { el: box, reload: load, filtersChanged: () => { page = 1; later(); } };
}

const live = new WeakMap();
const drawn = new Map();
export async function drawChart(container, type, labels, datasets, extra = {}) {
  await loadScript("chart.umd.js");
  drawn.set(container, [type, labels, datasets, extra]);
  const css = getComputedStyle(document.documentElement);
  Chart.defaults.color = css.getPropertyValue("--chart-text").trim() || "#64748b";
  Chart.defaults.borderColor = css.getPropertyValue("--chart-grid").trim() || "rgba(0,0,0,.1)";
  live.get(container)?.destroy();
  container.replaceChildren();
  const canvas = h("canvas");
  container.append(canvas);
  const pie = type === "pie";
  const chart = new Chart(canvas, {
    type,
    data: {
      labels,
      datasets: datasets.map((d, i) => ({
        ...d,
        backgroundColor: pie ? labels.map((_, k) => COLORS[k % COLORS.length]) : d.backgroundColor || COLORS[i % COLORS.length],
        borderColor: pie ? (css.getPropertyValue("--surface").trim() || "#fff") : d.borderColor || COLORS[i % COLORS.length],
        tension: 0.3,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: { legend: { display: pie || datasets.length > 1 } },
      scales: pie ? {} : { y: { beginAtZero: true, ticks: { precision: 0 } } },
      ...extra,
    },
  });
  live.set(container, chart);
  return chart;
}
export const chartBox = () => h("div", { class: "chart" });

window.addEventListener("themechange", () => drawn.forEach((args, container) => container.isConnected && drawChart(container, ...args)));
