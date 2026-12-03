// The rules that decide what the desktop app trusts, kept free of Electron so `node --test` can check
// them (test/guard.test.js): which server the window may show, which links leave for the browser,
// which of the app's own files a local screen may load, and what a message from a page may contain.
const path = require("path");

const MEET = "https://meet.kayaksa.com";
const SSO = "https://internal.kayaksa.com";
/** The app's own screens (start-up, offline, Settings, the screen-share picker) are served from this
 *  address by main.js, from a fixed list of files. They are not file:// pages, so they get no more
 *  rights than a web page and can never read other files on the computer. */
const UI_SCHEME = "kayak-app";
const UI = `${UI_SCHEME}://ui`;

function parse(u) { try { return new URL(String(u)); } catch { return null; } }
function originOf(u) { const x = parse(u); return x && x.origin !== "null" ? x.origin : ""; }
const isLoopback = (h) => h === "localhost" || h === "127.0.0.1";
const isKayakHost = (h) => h === "kayaksa.com" || h.endsWith(".kayaksa.com");

/** The server the window shows. In the installed app it is Kayak's own, over HTTPS: a policy file may
 *  choose another Kayak address (a staging server), and nothing else can move it. An environment
 *  variable or a local address is honoured only when the app is run from source by a developer. */
function chooseOrigin(wanted, fallback, packaged) {
  for (const w of wanted) {
    const u = typeof w === "string" && w.length <= 200 ? parse(w.trim()) : null;
    if (!u || u.username || u.password) continue;
    const kayak = u.protocol === "https:" && isKayakHost(u.hostname);
    const dev = !packaged && (u.protocol === "https:" || (u.protocol === "http:" && isLoopback(u.hostname)));
    if (kayak || dev) return u.origin;
  }
  return fallback;
}

/** Links that may be handed to the computer's browser or mail app. Nothing else ever is. */
function externalUrl(u) {
  if (typeof u !== "string" || u.length > 2048) return null;
  const x = parse(u);
  return x && (x.protocol === "https:" || x.protocol === "http:" || x.protocol === "mailto:") ? x.href : null;
}

const isUi = (u) => typeof u === "string" && (u === UI || u.startsWith(UI + "/"));
/** "/settings.html" for kayak-app://ui/settings.html, and "" for anything that is not one of the app's own screens. */
const uiPage = (u) => { const x = isUi(u) ? parse(u) : null; return x ? x.pathname : ""; };
const uiUrl = (file, query) => `${UI}/${file}${query ? "?" + new URLSearchParams(query) : ""}`;
const UI_TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const UI_SCRIPTS = new Set(["offline.js", "picker.js", "settings.js"]);
const UI_FILE = /^\/((?:fonts|icons)\/)?([A-Za-z0-9][A-Za-z0-9_@-]*(?:\.[A-Za-z0-9]+)?)(\.(?:html|css|js|svg|png|woff2))$/;
/** Which file, if any, a request for one of the app's own screens may read: pages, styles, pictures
 *  and fonts in src/, and only the three page scripts. Never main.js, a preload, or anything outside. */
function uiFile(url, root) {
  const u = parse(url);
  if (!u || u.protocol !== UI_SCHEME + ":" || u.host !== "ui") return null;
  let p; try { p = decodeURIComponent(u.pathname); } catch { return null; }
  const m = UI_FILE.exec(p);
  if (!m) return null;
  const name = m[2] + m[3];
  if (m[3] === ".js" && (m[1] || !UI_SCRIPTS.has(name))) return null;
  return { file: path.join(root, m[1] || "", name), type: UI_TYPES[m[3]] };
}
const UI_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// ----------------------------------------------------------------------------- what a message may contain
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v, max) => (typeof v === "string" && v.length <= max ? v : null);
/** A message is read only if all of it fits in a few kilobytes of plain data. */
function small(args, max = 8192) {
  try { const s = JSON.stringify(args); return typeof s === "string" && s.length <= max; } catch { return false; }
}
const SOURCE_ID = /^(screen|window):\d{1,12}:\d{1,12}$/;
const ACCOUNT_ID = /^[a-z0-9]{1,16}$/;
const ROOM_ID = /^[A-Za-z0-9-]{8,64}$/;
/** Where a notification may take the window when it is clicked: a path on Kayak's own server. */
function appPath(p, origin) {
  if (typeof p !== "string" || p.length > 300 || !p.startsWith("/") || p.startsWith("//") || /[\\\u0000-\u001f]/.test(p)) return null;
  const u = parse(origin + p);
  return u && u.origin === originOf(origin) ? u.href : null;
}
/** Files Meet's "Open" button hands straight to the computer: documents, pictures, sound and video.
 *  Anything that could run (a program, a script, an installer, a shortcut) is shown in its folder
 *  instead, so a page can never start one. */
const OPENS = new Set([".pdf", ".txt", ".csv", ".md", ".rtf", ".ics", ".vtt", ".json", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic",
  ".mp3", ".m4a", ".wav", ".ogg", ".mp4", ".m4v", ".mov", ".webm", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".zip"]);
const opensDirectly = (file) => typeof file === "string" && OPENS.has(path.extname(file).toLowerCase());

// ----------------------------------------------------------------------------- settings
const oneOf = (...list) => (v) => list.includes(v);
const bool = (v) => typeof v === "boolean";
const text = (max) => (v) => typeof v === "string" && v.length <= max;
const account = (a) => isObj(a) && typeof a.id === "string" && ACCOUNT_ID.test(a.id) && typeof a.label === "string" && a.label.length <= 40;
/** One rule per setting. A value that does not fit its rule is ignored, whoever sent it. */
const SETTING = {
  openAtLogin: bool, startInBackground: bool, closeToTray: bool, theme: oneOf("system", "light", "dark"), language: text(20),
  joinMuted: bool, joinCameraOff: bool, alwaysOnTopInMeeting: bool, miniOnShare: bool, confirmLeave: bool,
  notifications: bool, notificationSound: bool, quietDuringMeetings: bool,
  meetingReminderMinutes: (v) => Number.isInteger(v) && v >= 0 && v <= 120,
  shortcuts: isObj, globalShortcuts: bool,
  proxy: oneOf("system", "direct", "manual"), proxyRules: (v) => typeof v === "string" && v.length <= 300 && !/[\u0000-\u001f]/.test(v),
  hardwareAcceleration: bool, dataSaver: bool, autoUpdate: bool, updateChannel: oneOf("latest", "beta"), spellcheck: bool, askDownload: bool,
  accounts: (v) => Array.isArray(v) && v.length <= 4 && v.every(account),
  activeAccount: (v) => v === "main" || (typeof v === "string" && ACCOUNT_ID.test(v)), mainLabel: text(40),
};
const validSetting = (key, value) => Object.prototype.hasOwnProperty.call(SETTING, key) && SETTING[key](value) === true;

/** Where updates may come from: Kayak's own download address, over HTTPS, and on Windows only with the
 *  publisher's name recorded, because that name is what each downloaded update's signature is checked against. */
function updateFeedProblem(cfg, platform) {
  const u = parse(cfg && cfg.url);
  if (!cfg || cfg.provider !== "generic" || !u || u.protocol !== "https:" || !isKayakHost(u.hostname) || !u.pathname.startsWith("/download/")) return "feed";
  const names = [].concat(cfg.publisherName == null ? [] : cfg.publisherName);
  if (platform === "win32" && (!names.length || !names.every((n) => typeof n === "string" && n.trim()))) return "publisher";
  return null;
}

module.exports = { MEET, SSO, UI, UI_SCHEME, UI_CSP, originOf, chooseOrigin, externalUrl, isUi, uiPage, uiUrl, uiFile, isObj, str, small,
  SOURCE_ID, ACCOUNT_ID, ROOM_ID, appPath, opensDirectly, validSetting, updateFeedProblem };
