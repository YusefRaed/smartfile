// One-time admin setup. Protected by SETUP_KEY (server environment variable); locks once the admin limit is reached.
import { h, $ } from "../util.js";
import { initPage } from "../layout.js";
import { adminInfo, createAdmin } from "../auth.js";
import { alertBox } from "../ui.js";

await initPage();

async function render(success = "") {
  const { count, max, setup_enabled: enabled } = await adminInfo();
  if (count >= max) {
    return $("#app").replaceChildren(h("div", { class: "card narrow" },
      h("h2", null, "Setup is locked"),
      alertBox("success", success),
      h("p", null, `The maximum number of setup admin accounts (${max}) exists. Log in as an admin and use Admin > Users to manage roles.`),
      h("p", null, h("a", { class: "btn", href: "login.html" }, "Go to login"))));
  }
  if (!enabled) {
    return $("#app").replaceChildren(h("div", { class: "card narrow" },
      h("h2", null, "Admin setup is disabled"),
      h("p", null, "The server has no SETUP_KEY. Add SETUP_KEY=your-secret-key to the .env file (or the host's environment variables) and restart the server."),
      h("p", null, h("a", { href: "login.html" }, "Back to login"))));
  }
  const errorBox = h("div");
  const key = h("input", { id: "key", type: "password", required: true, maxlength: 200, autocomplete: "off" });
  const email = h("input", { id: "email", type: "email", required: true, maxlength: 254, autocomplete: "email" });
  const password = h("input", { id: "password", type: "password", required: true, minlength: 8, maxlength: 128, autocomplete: "new-password" });
  const confirm = h("input", { id: "confirm", type: "password", required: true, maxlength: 128, autocomplete: "new-password" });
  const button = h("button", { type: "submit" }, "Create admin");
  async function submit(e) {
    e.preventDefault();
    errorBox.replaceChildren();
    if (password.value !== confirm.value) return errorBox.append(alertBox("error", "Passwords do not match."));
    button.disabled = true;
    try {
      const admin = await createAdmin(email.value, password.value, key.value);
      await render(`Admin account created for ${admin.email}.`);
    } catch (err) {
      errorBox.replaceChildren(alertBox("error", err.message));
      button.disabled = false;
    }
  }
  $("#app").replaceChildren(h("form", { class: "card narrow", onsubmit: submit },
    h("h2", null, "Admin setup"),
    h("p", { class: "muted" }, `${count} of ${max} admin accounts exist. Enter the setup key from the server's .env file to create one. After ${max} admins this page locks.`),
    alertBox("success", success),
    errorBox,
    h("label", { for: "key" }, "Setup key (SETUP_KEY)"), key,
    h("label", { for: "email" }, "Admin email"), email,
    h("label", { for: "password" }, "Password (8+ characters, a letter and a number)"), password,
    h("label", { for: "confirm" }, "Confirm password"), confirm,
    h("p", null, button),
    h("p", { class: "muted small" }, h("a", { href: "login.html" }, "Back to login"))));
}
await render();
