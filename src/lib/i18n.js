import en from "./locales/en.js";
import es from "./locales/es.js";

const LOCALES = { en, es };
const STORAGE_KEY = "app_locale";
const DEFAULT_LOCALE = "en";

let currentLocale = DEFAULT_LOCALE;
const listeners = new Set();

function interpolate(template, params = {}) {
  if (typeof template !== "string") return String(template ?? "");
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    const value = params[key];
    return value == null ? `{${key}}` : String(value);
  });
}

function resolveKey(key, params) {
  const dict = LOCALES[currentLocale] ?? LOCALES.en;
  const fallback = LOCALES.en;

  if (params.count != null) {
    const pluralKey = `${key}_${params.count === 1 ? "one" : "other"}`;
    if (dict[pluralKey] != null) return dict[pluralKey];
    if (fallback[pluralKey] != null) return fallback[pluralKey];
  }

  if (dict[key] != null) return dict[key];
  if (fallback[key] != null) return fallback[key];
  return key;
}

export function getLocale() {
  return currentLocale;
}

export function getLocaleLabel(locale) {
  return LOCALES[locale]?.["settings.languageName"] ?? locale;
}

export function getSupportedLocales() {
  return ["en", "es"];
}

export function setLocale(locale) {
  if (!LOCALES[locale]) return;
  currentLocale = locale;
  localStorage.setItem(STORAGE_KEY, locale);
  document.documentElement.lang = locale;
  for (const fn of listeners) fn(currentLocale);
}

export function onLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function t(key, params = {}) {
  const template = resolveKey(key, params);
  return interpolate(template, params);
}

export function initI18n() {
  const stored = localStorage.getItem(STORAGE_KEY);
  setLocale(stored && LOCALES[stored] ? stored : DEFAULT_LOCALE);
}

const STATIC_BINDINGS = [
  { sel: "title", key: "app.title", attr: "text" },
  { sel: "#sidebar-toggle", key: "common.sidebarToggleAria", attr: "aria-label" },
  { sel: "#sidebar-toggle", key: "common.sidebarToggleTitle", attr: "title" },
  { sel: ".header-left h1", key: "app.title", attr: "text" },
  { sel: "#search", key: "common.searchPlaceholder", attr: "placeholder" },
  { sel: "#refresh-btn", key: "common.refresh", attr: "text" },
  { sel: ".sidebar-header", key: "common.sidebarHeader", attr: "text" },
  { sel: '#cut-selected', key: "toolbar.cut", attr: "text" },
  { sel: '#copy-selected', key: "toolbar.copy", attr: "text" },
  { sel: '#paste-items', key: "toolbar.paste", attr: "text" },
  { sel: '#undo-action', key: "toolbar.undo", attr: "text" },
  { sel: '#delete-selected', key: "toolbar.deleteSelected", attr: "text" },
  { sel: '#select-all', key: "toolbar.selectAll", attr: "text" },
  { sel: '#sort-folder', key: "toolbar.sortFolder", attr: "text" },
  { sel: '#sort-folder-recursive', key: "toolbar.sortFolderRecursive", attr: "text" },
  { sel: '#ui-locale-label', key: "settings.uiLanguage", attr: "text" },
];

const TAB_KEYS = {
  explore: "common.tab.explore",
  duplicates: "common.tab.duplicates",
  empty: "common.tab.empty",
  "folder-dupes": "common.tab.folderDupes",
  organize: "common.tab.organize",
};

export function applyStaticI18n() {
  for (const { sel, key, attr } of STATIC_BINDINGS) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const value = t(key);
    if (attr === "text") el.textContent = value;
    else el.setAttribute(attr, value);
  }

  document.querySelectorAll(".tab").forEach((tab) => {
    const view = tab.dataset.view;
    if (TAB_KEYS[view]) tab.textContent = t(TAB_KEYS[view]);
  });

  const localeSelect = document.getElementById("ui-locale");
  if (localeSelect) {
    localeSelect.value = currentLocale;
    for (const option of localeSelect.options) {
      option.textContent = t(`settings.locale.${option.value}`);
    }
  }
}
