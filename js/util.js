export const COLORS = ["#2563eb", "#16a34a", "#f59e0b", "#dc2626", "#7c3aed", "#0891b2"];

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "value") value = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  if (value !== undefined) el.value = value;
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const nowIso = () => new Date().toISOString();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const uid = () => crypto.randomUUID();

export function fmtBytes(n) {
  if (n === null || n === undefined) return "-";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}
export const fmtDate = (s) => (s ? new Date(s).toLocaleString() : "-");
export const fmtMoney = (cents, cur = "USD") => `${cur === "USD" ? "$" : cur + " "}${(cents / 100).toFixed(2)}`;
export const icontains = (hay, needle) => String(hay ?? "").toLowerCase().includes(String(needle).toLowerCase());

export function paginate(items, page = 1, perPage = 10) {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const p = Math.min(Math.max(1, Number(page) || 1), pages);
  return { items: items.slice((p - 1) * perPage, p * perPage), page: p, perPage, total, pages: total ? pages : 0 };
}

export function debounce(fn, ms = 250) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const scripts = new Map();
export function loadScript(relativeToLibs) {
  if (!scripts.has(relativeToLibs)) {
    scripts.set(relativeToLibs, new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = new URL("../libs/" + relativeToLibs, import.meta.url).href;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Could not load library " + relativeToLibs));
      document.head.append(s);
    }));
  }
  return scripts.get(relativeToLibs);
}

export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
