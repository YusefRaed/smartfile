// The one place to find any tool: search, "drop a file and we suggest", group chips and a grouped grid.
// Used by the Tools page and by the home page, so both always show the same thing.
import { h } from "./util.js";
import { TOOLS, GROUPS, groupOf, searchTools, suggestTools, withFile } from "./tools.js";
const accent = (id) => GROUPS.find((g) => g.id === groupOf(id))?.color;
import { putHandoff } from "./handoff.js";

const tile = (t) => h("a", { class: "feature", href: t.href, "data-id": t.id, style: `--accent:${accent(t.id)}` },
  h("span", { class: "feature-icon", "aria-hidden": "true" }, t.icon),
  h("span", { class: "feature-copy" }, h("h3", null, t.title, t.vip ? h("span", { class: "vip-badge" }, "VIP") : null), h("p", null, t.text)));

export function toolPicker({ autofocus = false } = {}) {
  let query = "", group = GROUPS.some((g) => `#${g.id}` === location.hash) ? location.hash.slice(1) : "all";
  const search = h("input", { type: "search", id: "tool-search", placeholder: "What do you want to do? e.g. merge, split, shrink, sign, number pages...", "aria-label": "Search tools", autocomplete: "off" });
  const chips = h("div", { class: "tp-chips", role: "tablist" });
  const body = h("div", { class: "tp-body" });
  const count = h("p", { class: "muted small tp-count", "aria-live": "polite" });

  function render() {
    const inGroup = (t) => group === "all" || GROUPS.find((g) => g.id === group)?.ids.includes(t.id);
    chips.replaceChildren(...[{ id: "all", title: `All (${TOOLS.length})` }, ...GROUPS.map((g) => ({ id: g.id, title: g.title, color: g.color }))].map((c) =>
      h("button", { type: "button", class: `chip ${group === c.id ? "on" : ""}`, style: `--accent:${c.color || "var(--primary)"}`, role: "tab", "aria-selected": String(group === c.id), onclick: () => { group = c.id; render(); } }, c.title)));
    if (query.trim()) {
      const hits = searchTools(query).filter(inGroup);
      count.textContent = hits.length ? `${hits.length} tool${hits.length === 1 ? "" : "s"} found. Press Enter to open the first.` : "";
      body.replaceChildren(hits.length ? h("div", { class: "feature-grid" }, hits.map(tile)) : h("p", { class: "muted tool-none" }, "No tool matches that. Try \"merge\", \"compress\", \"convert\" or \"edit\", or clear the search to see everything."));
      return;
    }
    count.textContent = "";
    body.replaceChildren(...GROUPS.filter((g) => group === "all" || g.id === group).map((g) =>
      h("section", { class: "tp-group", style: `--accent:${g.color}` }, h("h2", null, h("i", { class: "dot", "aria-hidden": "true" }), g.title, h("span", { class: "muted small" }, ` ${g.text}`)),
        h("div", { class: "feature-grid" }, g.ids.map((id) => TOOLS.find((t) => t.id === id)).map(tile)))));
  }
  search.addEventListener("input", () => { query = search.value; render(); });
  search.addEventListener("keydown", (e) => {
    const best = query.trim() ? searchTools(query).find((t) => group === "all" || GROUPS.find((g) => g.id === group)?.ids.includes(t.id)) : null;
    if (e.key === "Enter" && best) { e.preventDefault(); location.href = best.href; }
    if (e.key === "Escape") { search.value = query = ""; render(); }
  });
  document.addEventListener("keydown", (e) => { if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") { e.preventDefault(); search.focus(); } });

  // Smart drop: drop any file and get a list of what can be done with it. The file is handed to the next page inside the browser.
  const smartInput = h("input", { type: "file", id: "smart-file", class: "visually-hidden", accept: ".pdf,.docx,.xlsx,.jpg,.jpeg,.png" });
  const sdTitle = h("strong", null, "Not sure? Drop a file here");
  const sdHint = h("span", { class: "muted small" }, "We will suggest what to do with it.");
  const smartDrop = h("label", { class: "smart-drop", for: "smart-file" }, h("span", { class: "drop-icon", "aria-hidden": "true" }, "\u2191"), h("span", { class: "sd-copy" }, sdTitle, sdHint));
  const suggestions = h("div", { class: "suggest", hidden: true });
  function offer(file) {
    const tools = suggestTools(file.name);
    sdTitle.textContent = file.name;
    sdHint.textContent = tools.length ? "What do you want to do with it?" : "That file type is not supported. SmartFile works with PDF, Word, Excel, JPG and PNG files.";
    smartDrop.classList.toggle("has-file", tools.length > 0);
    suggestions.hidden = !tools.length;
    suggestions.replaceChildren(...tools.map((t) => h("button", { type: "button", class: "chip", onclick: async () => {
      try { await putHandoff(file); location.href = withFile(t.href); } catch { location.href = t.href; }
    } }, `${t.icon} ${t.title}`)));
  }
  smartInput.addEventListener("change", () => smartInput.files[0] && offer(smartInput.files[0]));
  ["dragenter", "dragover"].forEach((t) => smartDrop.addEventListener(t, (e) => { e.preventDefault(); smartDrop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => smartDrop.addEventListener(t, (e) => { e.preventDefault(); smartDrop.classList.remove("over"); }));
  smartDrop.addEventListener("drop", (e) => e.dataTransfer?.files?.[0] && offer(e.dataTransfer.files[0]));

  render();
  const root = h("div", { class: "tool-picker" }, h("div", { class: "tool-finder" }, search, smartDrop, smartInput, suggestions), chips, count, body);
  if (autofocus) setTimeout(() => search.focus(), 0);
  return root;
}
