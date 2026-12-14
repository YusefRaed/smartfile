// Serves both login.html and register.html.
import { h, $ } from "../util.js";
import { initPage } from "../layout.js";
import * as A from "../auth.js";
import { alertBox } from "../ui.js";

const isLogin = !location.pathname.endsWith("register.html");
// After signing in, return to the page the visitor was trying to open (for example operations.html?op=ocr).
const wanted = new URLSearchParams(location.search).get("next") || "";
const goTo = /^[a-z][a-z-]*\.html(\?[A-Za-z0-9_=&%.-]*)?$/i.test(wanted) && !/^(login|register)\.html/i.test(wanted) ? wanted : "dashboard.html";
const keep = location.search;
await initPage({ access: "guest" });

const errorBox = h("div");
const email = h("input", { id: "email", type: "email", required: true, maxlength: 254, autocomplete: "email" });
const password = h("input", { id: "password", type: "password", required: true, minlength: isLogin ? 1 : 8, maxlength: 128, autocomplete: isLogin ? "current-password" : "new-password" });
const confirm = isLogin ? null : h("input", { id: "confirm", type: "password", required: true, maxlength: 128, autocomplete: "new-password" });
const idleText = isLogin ? "Log in" : "Register";
const button = h("button", { type: "submit" }, idleText);

async function submit(e) {
  e.preventDefault();
  errorBox.replaceChildren();
  if (!isLogin && password.value !== confirm.value) return errorBox.append(alertBox("error", "Passwords do not match."));
  button.disabled = true;
  button.textContent = "Please wait...";
  try {
    await (isLogin ? A.login : A.register)(email.value, password.value);
    location.href = goTo;
  } catch (err) {
    errorBox.replaceChildren(alertBox("error", err.message));
    button.disabled = false;
    button.textContent = idleText;
  }
}

const noAdmin = isLogin && (await A.adminCount()) === 0;
$("#app").replaceChildren(
  h("form", { class: "card narrow", onsubmit: submit },
    h("h2", null, isLogin ? "Log in" : "Create account"),
    errorBox,
    h("label", { for: "email" }, "Email"), email,
    h("label", { for: "password" }, "Password" + (isLogin ? "" : " (8+ characters, a letter and a number)")), password,
    confirm ? [h("label", { for: "confirm" }, "Confirm password"), confirm] : null,
    h("p", null, button),
    h("p", { class: "muted small" }, isLogin
      ? ["No account? ", h("a", { href: `register.html${keep}` }, "Register")]
      : ["Already registered? ", h("a", { href: `login.html${keep}` }, "Log in")]),
    noAdmin ? h("p", { class: "muted small" }, "No admin account exists yet. ", h("a", { href: "setup.html" }, "Run the one-time admin setup"), ".") : null));
