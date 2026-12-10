import { h, $ } from "../util.js";
import { CATEGORIES } from "../config.js";
import { initPage } from "../layout.js";
import { submitFeedback } from "../feedback.js";
import { alertBox, select } from "../ui.js";

const user = await initPage({ access: "user" });
const status = h("div");
const category = select("category", CATEGORIES, "bug");
const message = h("textarea", { id: "message", rows: 6, required: true, minlength: 10, maxlength: 2000 });
const button = h("button", { type: "submit" }, "Send");

async function submit(e) {
  e.preventDefault();
  button.disabled = true;
  button.textContent = "Sending...";
  try {
    const d = await submitFeedback(user, { category: category.value, message: message.value });
    status.replaceChildren(alertBox("success", d.message));
    message.value = "";
  } catch (err) {
    status.replaceChildren(alertBox("error", err.message));
  }
  button.disabled = false;
  button.textContent = "Send";
}

$("#app").replaceChildren(h("form", { class: "card narrow", onsubmit: submit },
  h("h2", null, "Report an issue or send feedback"),
  h("p", { class: "muted" }, "Only the SmartFile admins can read this."),
  status,
  h("label", { for: "category" }, "Category"), category,
  h("label", { for: "message" }, "Message (10 to 2000 characters)"), message,
  h("p", null, button)));
