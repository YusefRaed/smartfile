import { h, $ } from "../util.js";
import { initPage } from "../layout.js";
import { toolPicker } from "../toolPicker.js";
import { TOOLS } from "../tools.js";

await initPage({ access: "user" });
$("#app").append(h("div", { class: "tp-head" }, h("h1", null, "All tools"), h("span", { class: "muted small" }, `${TOOLS.length} tools \u00b7 press / to search`)),
  toolPicker({ autofocus: true }));
