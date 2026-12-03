// Settings for Meet by Kayak. A person's choices live in settings.json in the app's own data folder.
// IT teams can fix any setting for everyone on a machine with a policy file; a policy value always
// wins and shows as "Set by your organisation" in Settings.
//   Windows: %ProgramData%\Kayak\Meet\policy.json
//   macOS:   /Library/Application Support/Kayak/Meet/policy.json
const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const { validSetting } = require("./guard");

const DEFAULTS = {
  // General
  openAtLogin: false,
  startInBackground: false,
  closeToTray: true,
  theme: "system",                 // system | light | dark
  language: "system",
  // Meetings
  joinMuted: false,
  joinCameraOff: false,
  alwaysOnTopInMeeting: true,      // the mini window floats above other apps while you share
  miniOnShare: true,               // shrink to the mini window when you share your screen
  confirmLeave: true,
  // Notifications
  notifications: true,
  notificationSound: true,
  quietDuringMeetings: true,       // no chat pop-ups while you are in a meeting
  meetingReminderMinutes: 5,
  // Shortcuts (Electron accelerators). Global ones work even when the app is in the background.
  shortcuts: {
    toggleMute: "CommandOrControl+Shift+M",
    toggleCamera: "CommandOrControl+Shift+O",
    raiseHand: "CommandOrControl+Shift+K",
    shareScreen: "CommandOrControl+Shift+E",
    showApp: "CommandOrControl+Shift+J",
  },
  globalShortcuts: true,
  // Network and performance
  proxy: "system",                 // system | direct | manual
  proxyRules: "",
  hardwareAcceleration: true,
  dataSaver: false,                // lower video quality on slow or metered connections
  // Updates
  autoUpdate: true,
  updateChannel: "latest",         // latest | beta
  // Privacy
  spellcheck: true,
  // Downloads
  askDownload: false,
  // Accounts: extra Meet accounts, each in its own separate storage on this computer
  accounts: [],
  activeAccount: "main",
  mainLabel: "Main account",
};

// A policy file may also set these. `server` and `sso` are checked again in main.js: the installed app
// only ever accepts one of Kayak's own addresses.
const POLICY_ONLY = { server: "string", sso: "string", allowSignOut: "boolean", disableUpdates: "boolean" };
/** Keep only the settings that exist and whose value fits its rule (guard.js). Used for what a page
 *  sends, for the file on disk and for the policy file alike, so a damaged or edited file cannot put
 *  a value of the wrong kind into the app. */
function clean(raw, policy = false) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (policy && k in POLICY_ONLY) { if (typeof v === POLICY_ONLY[k] && String(v).length <= 200) out[k] = v; continue; }
    if (!(k in DEFAULTS) || !validSetting(k, v)) continue;
    out[k] = k === "shortcuts" ? pickStrings(v) : v;
  }
  return out;
}

function policyPath() {
  if (process.platform === "win32") return path.join(process.env.ProgramData || "C:\\ProgramData", "Kayak", "Meet", "policy.json");
  if (process.platform === "darwin") return "/Library/Application Support/Kayak/Meet/policy.json";
  return "/etc/kayak/meet/policy.json";
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

class Store {
  constructor() {
    this.file = path.join(app.getPath("userData"), "settings.json");
    this.policy = clean(readJson(policyPath()), true);
    this.user = clean(readJson(this.file));
    this.listeners = new Set();
  }
  get all() {
    const merged = { ...DEFAULTS, ...this.user, ...this.policy };
    merged.shortcuts = { ...DEFAULTS.shortcuts, ...(this.user.shortcuts || {}), ...(this.policy.shortcuts || {}) };
    return merged;
  }
  get(key) { return this.all[key]; }
  locked() { return Object.keys(this.policy); }
  set(patch) {
    const ok = clean(patch);                                   // unknown settings and values of the wrong kind are dropped
    for (const k of Object.keys(ok)) {
      if (k in this.policy) delete ok[k];                      // locked by policy
      else if (k === "shortcuts") ok[k] = { ...this.all.shortcuts, ...ok[k] };
    }
    this.user = { ...this.user, ...ok };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.user, null, 2));
      fs.renameSync(this.file + ".tmp", this.file);
    } catch (e) { console.error("Could not save settings", e); }
    for (const fn of this.listeners) fn(this.all, ok);
    return this.all;
  }
  reset() { this.user = {}; return this.set({}); }
  onChange(fn) { this.listeners.add(fn); }
}

function pickStrings(o) {
  const out = {};
  for (const [k, v] of Object.entries(o || {})) if (k in DEFAULTS.shortcuts && typeof v === "string" && v.length < 60) out[k] = v;
  return out;
}

module.exports = { Store, DEFAULTS };
