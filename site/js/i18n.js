// i18n — strings live in /lang/<code>.json. Missing keys fall back to English.

export const LANGS = { en: "English", fr: "Français", sv: "Svenska" };

let strings = {};
let fallback = {};
let current = "en";

export function detectLang(saved) {
  if (saved && LANGS[saved]) return saved;
  const nav = (navigator.language || "en").slice(0, 2).toLowerCase();
  return LANGS[nav] ? nav : "en";
}

export async function loadLang(code) {
  current = LANGS[code] ? code : "en";
  const load = async (c) => (await fetch(`lang/${c}.json`)).json();
  fallback = await load("en");
  strings = current === "en" ? fallback : { ...fallback, ...(await load(current)) };
  document.documentElement.lang = current;
}

export function lang() { return current; }

export function t(key, vars = {}) {
  let s = strings[key] ?? fallback[key] ?? key;
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, v);
  return s;
}

/** Translate static markup: data-i18n="key", data-i18n-attr="placeholder:key,title:key" */
export function translateDom(root = document) {
  root.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll("[data-i18n-attr]").forEach((el) => {
    for (const pair of el.dataset.i18nAttr.split(",")) {
      const [attr, key] = pair.split(":");
      el.setAttribute(attr.trim(), t(key.trim()));
    }
  });
}

export function formatDate(iso, withTime = true) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString(current, withTime
    ? { dateStyle: "medium", timeStyle: "short" }
    : { dateStyle: "medium" });
}

export function relativeTime(iso) {
  const diff = (Date.parse(iso) - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(current, { numeric: "auto" });
  const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
  for (const [u, s] of units) if (Math.abs(diff) >= s) return rtf.format(Math.round(diff / s), u);
  return rtf.format(Math.round(diff), "second");
}
