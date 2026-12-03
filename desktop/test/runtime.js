// Starts the real desktop app and checks its security model in the running program: `npm run test:runtime`.
//
// What it does: runs Electron from node_modules against a stand-in for Meet on this computer (two tiny
// local web servers: one plays meet.kayaksa.com, the other plays "some other website"), drives the
// windows with Playwright, and checks what a page can and cannot do. Nothing outside this computer is
// contacted. The app's own switch for this is KAYAK_MEET_URL, which only works when the app is run
// from source.
//
// What it is not: this is an unsigned development run. It says nothing about the installer, code
// signing, notarisation, automatic updates, or the fuses (they are set when the app is packaged; see
// test/packaged.js and RELEASE.md). On Linux it needs a display: it starts Xvfb if there is none. As
// root, Chromium refuses to start with its sandbox, so the app is started as the unprivileged user
// "nobody" (setpriv); where that is not possible it says so and runs without the sandbox.
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const DESKTOP = path.join(__dirname, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (cmd) => spawnSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }).status === 0;
let pass = 0, fail = 0;
const failed = [];
function ok(cond, text) { if (cond) { pass++; console.log(`  ok    ${text}`); } else { fail++; failed.push(text); console.log(`  FAIL  ${text}`); } }
async function until(fn, ms = 10_000, step = 100) { const end = Date.now() + ms; for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() > end) return null; await sleep(step); } }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function serve(host, routes) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, "http://x");
      const r = routes[u.pathname];
      if (!r) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Not found"); }
      if (r.to) { res.writeHead(302, { location: r.to() }); return res.end(); }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(r.html());
    });
    srv.listen(0, host, () => resolve({ srv, origin: `http://${host}:${srv.address().port}` }));
  });
}
const pageOf = (title, body = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

/** A display for Linux machines without one. */
async function display() {
  if (process.platform !== "linux" || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return null;
  if (!has("Xvfb")) return { blocked: "There is no display on this machine and Xvfb is not installed." };
  for (let n = 90; n < 110; n++) {
    if (fs.existsSync(`/tmp/.X11-unix/X${n}`)) continue;
    const x = spawn("Xvfb", [`:${n}`, "-ac", "-screen", "0", "1440x900x24", "-nolisten", "tcp"], { stdio: "ignore" });
    const up = await until(() => fs.existsSync(`/tmp/.X11-unix/X${n}`) && x.exitCode === null, 5000);
    if (up) { process.env.DISPLAY = `:${n}`; return { stop: () => x.kill() }; }
    x.kill();
  }
  return { blocked: "Xvfb did not start." };
}

async function main() {
  const { _electron } = require("playwright-core");
  const electronPath = require("electron"); // downloads Electron on first use (it no longer does so at install time)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kayak-meet-test-"));
  const x = await display();
  if (x?.blocked) { console.log(`BLOCKED: ${x.blocked}`); process.exit(2); }

  // As root on Linux Chromium will not start sandboxed. Start the app as "nobody" so the sandbox is real.
  let exe = electronPath, sandbox = "on";
  const args = [DESKTOP, `--user-data-dir=${path.join(tmp, "data")}`, "--use-fake-device-for-media-stream"];
  if (process.platform === "linux" && process.getuid() === 0) {
    const readable = spawnSync("setpriv", ["--reuid=65534", "--regid=65534", "--clear-groups", "test", "-r", path.join(DESKTOP, "src", "main.js")]).status === 0;
    if (has("setpriv") && readable) {
      exe = path.join(tmp, "electron-as-nobody.sh");
      fs.writeFileSync(exe, `#!/bin/sh\nexec setpriv --reuid=65534 --regid=65534 --clear-groups "${electronPath}" "$@"\n`, { mode: 0o755 });
      fs.chownSync(tmp, 65534, 65534); fs.chmodSync(tmp, 0o711);
      fs.mkdirSync(path.join(tmp, "home")); fs.chownSync(path.join(tmp, "home"), 65534, 65534);
    } else { args.push("--no-sandbox"); sandbox = "OFF (this machine runs the test as root and cannot switch to another user)"; }
  }

  let OTHER = "";
  const meet = await serve("127.0.0.1", {
    "/app": { html: () => pageOf("Fake Meet", `<a id="out" href="${OTHER}/landing">another site</a> <button id="share">share</button>`) },
    "/login": { html: () => pageOf("Fake sign-in") },
    "/frame": { html: () => pageOf("Fake Meet with a frame", `<iframe id="f" src="${OTHER}/embed" allow="camera; microphone; display-capture"></iframe>`) },
    "/redirect-out": { to: () => `${OTHER}/redirected` },
  });
  const other = await serve("localhost", { "/landing": { html: () => pageOf("Another site") }, "/embed": { html: () => pageOf("Embedded") }, "/rogue": { html: () => pageOf("Rogue") }, "/redirected": { html: () => pageOf("Redirected") } });
  const MEET = meet.origin; OTHER = other.origin;

  const env = { ...process.env, KAYAK_MEET_URL: MEET, HOME: exe === electronPath ? process.env.HOME : path.join(tmp, "home"), XDG_CONFIG_HOME: path.join(tmp, "home"), XDG_CACHE_HOME: path.join(tmp, "home") };
  delete env.NODE_OPTIONS; delete env.ELECTRON_RUN_AS_NODE;
  if (exe === electronPath) { delete env.XDG_CONFIG_HOME; delete env.XDG_CACHE_HOME; }

  const watchdog = setTimeout(() => { console.log("  FAIL  the run took longer than five minutes and was stopped"); process.exit(1); }, 300_000);
  let app;
  try {
    // chromiumSandbox: on Linux Playwright otherwise adds --no-sandbox by itself, and the run would prove less than it says.
    app = await _electron.launch({ executablePath: exe, args, env, timeout: 60_000, chromiumSandbox: sandbox === "on" });
  } catch (e) {
    console.log(`BLOCKED: Electron did not start here. ${String(e.message).split("\n").slice(0, 6).join(" | ")}`);
    x?.stop?.(); process.exit(2);
  }
  try {
    // ------------------------------------------------------------------ start-up
    console.log("Start-up");
    const info = await app.evaluate(({ app }) => ({ electron: process.versions.electron, chrome: process.versions.chrome, packaged: app.isPackaged, version: app.getVersion(), platform: process.platform, uid: process.getuid?.() ?? null, userData: app.getPath("userData") }));
    console.log(`  Electron ${info.electron}, Chromium ${info.chrome}, app ${info.version}, ${info.platform}, ${info.packaged ? "packaged" : "run from source"}, Chromium sandbox ${sandbox}${info.uid != null ? `, user id ${info.uid}` : ""}`);
    ok(/^45\./.test(info.electron) && !info.packaged && info.version === require("../package.json").version, `runs on the pinned Electron (${info.electron}) from source, as version ${info.version}`);
    ok(info.userData === path.join(tmp, "data"), "uses a throw-away data folder, not a real person's settings");
    // Record instead of really opening a browser, a file or a dialog on the test machine.
    await app.evaluate(({ shell, dialog }) => {
      globalThis.__opened = []; globalThis.__paths = [];
      shell.openExternal = async (u) => { globalThis.__opened.push(String(u)); };
      shell.openPath = async (p) => { globalThis.__paths.push(`open ${p}`); return ""; };
      shell.showItemInFolder = (p) => { globalThis.__paths.push(`show ${p}`); };
      dialog.showMessageBox = async () => ({ response: 1 });
      dialog.showMessageBoxSync = () => 0;
    });
    const opened = () => app.evaluate(() => globalThis.__opened.slice());
    const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()));
    const main = await app.firstWindow();
    await main.waitForURL(`${MEET}/app`, { timeout: 30_000 });
    ok(main.url() === `${MEET}/app` && (await main.title()) === "Fake Meet", "the window opens the allowed server and nothing else");
    const prefs = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => { const p = w.webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webSecurity: p.webSecurity, webviewTag: p.webviewTag, insecure: p.allowRunningInsecureContent }; }));
    ok(prefs.length === 1 && prefs.every((p) => p.sandbox === true && p.contextIsolation === true && p.nodeIntegration === false && p.webSecurity === true && p.webviewTag === false && p.insecure === false), "the window is sandboxed, isolated from the bridge, has no Node.js, and web security is on");
    if (process.platform === "linux") {
      const pid = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getOSProcessId());
      let seccomp = ""; try { seccomp = (fs.readFileSync(`/proc/${pid}/status`, "utf8").match(/Seccomp:\s*(\d)/) || [])[1] || ""; } catch {}
      if (sandbox === "on") ok(seccomp === "2", "the page's process runs under the operating system's sandbox (a seccomp filter is in force)");
      else console.log("  note  the operating system's sandbox was not exercised in this run");
    }

    // ------------------------------------------------------------------ what Meet's page is given
    console.log("What the bridge gives Meet's own page");
    const surface = await main.evaluate(() => {
      const walk = (o) => Object.keys(o).sort().map((k) => (o[k] && typeof o[k] === "object" ? `${k}{${walk(o[k]).join(",")}}` : `${k}:${typeof o[k]}`));
      return { desktop: walk(window.kayakDesktop || {}), ui: typeof window.kayakUi, require: typeof window.require, process: typeof window.process, module: typeof window.module, buffer: typeof window.Buffer, ipc: typeof window.ipcRenderer, electron: typeof window.electron, mark: document.documentElement.dataset.desktop };
    });
    const expected = ["app{accounts{add:function,list:function,remove:function,rename:function,switch:function},displays:function,downloads{cancel:function,clear:function,list:function,onChange:function,open:function,show:function},info:function,openDesktopSettings:function,present:function,set:function,update{check:function,install:function,onStatus:function},zoom:function}",
      "attention:function", "meeting:function", "mini:function", "notify:function", "onCommand:function", "platform:string", "prefs:function", "setBadge:function"];
    ok(same(surface.desktop, expected), `Meet gets exactly the intended bridge and no more${same(surface.desktop, expected) ? "" : ": " + surface.desktop.join(" ")}`);
    ok(surface.require === "undefined" && surface.process === "undefined" && surface.module === "undefined" && surface.buffer === "undefined" && surface.ipc === "undefined" && surface.electron === "undefined" && surface.ui === "undefined", "no Node.js, no Electron and no raw messaging are reachable from the page");
    const live = await main.evaluate(async () => ({ prefs: await window.kayakDesktop.prefs(), info: await window.kayakDesktop.app.info(), accounts: await window.kayakDesktop.app.accounts.list() }));
    ok(typeof live.prefs?.joinMuted === "boolean" && live.info?.version === info.version && live.accounts?.active === "main", "and the bridge works for Meet: preferences, app details and accounts answer");

    // ------------------------------------------------------------------ staying on the allowed server
    console.log("Navigation and new windows");
    await main.evaluate((u) => { location.href = u; }, `${OTHER}/landing`);
    ok(!!(await until(async () => (await opened()).includes(`${OTHER}/landing`))) && main.url() === `${MEET}/app`, "a link to another site does not load in the app: it is handed to the browser");
    const popup = await main.evaluate((u) => window.open(u) === null, `${OTHER}/popup`);
    ok(popup && !!(await until(async () => (await opened()).includes(`${OTHER}/popup`))) && (await windows()).length === 1, "window.open for another site opens no window: it is handed to the browser");
    await main.evaluate(() => { location.href = "/redirect-out"; });
    ok(!!(await until(async () => (await opened()).includes(`${OTHER}/redirected`))) && main.url() === `${MEET}/app`, "a redirect from the allowed server to another site is stopped the same way");
    const before = (await opened()).length;
    for (const u of ["file:///etc/passwd", "kayak-app://ui/settings.html", "javascript:void(document.title='changed')", "data:text/html,<h1>x</h1>", "kayakmeet://join/abc-defg-hij"]) { await main.evaluate((v) => { try { location.href = v; } catch {} }, u).catch(() => {}); await sleep(250); }
    ok(main.url() === `${MEET}/app` && (await opened()).length === before, "the page cannot send the window to a file, to the app's own screens or to any other kind of address, and none of those is handed to the computer");
    ok((await main.evaluate((u) => window.open(u) === null, "file:///etc/passwd")) && (await windows()).length === 1 && (await opened()).length === before, "window.open with a file address opens nothing at all");
    await app.evaluate(({ BrowserWindow }, u) => BrowserWindow.getAllWindows()[0].loadURL(u).catch(() => {}), `${OTHER}/rogue`);
    ok(!!(await until(() => main.url() === `${MEET}/app`, 15_000)), "even if another site were loaded into the window by force, the window goes straight back to Meet");
    await main.waitForLoadState("load");
    await main.evaluate((u) => { window.open(u); }, `${MEET}/login`);
    ok(!!(await until(() => main.url() === `${MEET}/login`)) && (await windows()).length === 1, "a link to Meet's own pages opens in the same window, never a second one");
    await main.goto(`${MEET}/app`);
    ok((await opened()).every((u) => /^https?:\/\//.test(u)), "everything handed to the browser was a web address");

    // ------------------------------------------------------------------ other sites
    console.log("Another site inside the app");
    await main.goto(`${MEET}/frame`);
    const frame = await until(() => main.frames().find((f) => f.url().startsWith(OTHER)), 10_000);
    const inFrame = frame ? await frame.evaluate(async () => ({ bridge: typeof window.kayakDesktop, ui: typeof window.kayakUi, require: typeof window.require, media: await navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "allowed", (e) => e.name) })) : null;
    ok(inFrame && inFrame.bridge === "undefined" && inFrame.ui === "undefined" && inFrame.require === "undefined", "another site framed inside Meet gets no bridge at all");
    ok(inFrame && inFrame.media === "NotAllowedError", `and is refused the microphone even when the frame is marked as allowed to ask (${inFrame?.media})`);
    await main.goto(`${MEET}/app`);
    // A second window as it would be if another site ever reached the top of an app window: same preload, same session.
    const rogue = async (file, originArg) => {
      const waiting = app.waitForEvent("window");
      await app.evaluate(({ BrowserWindow }, o) => { const w = new BrowserWindow({ show: false, webPreferences: { preload: o.preload, additionalArguments: [`--km-origin=${o.origin}`], contextIsolation: true, sandbox: true, nodeIntegration: false, partition: "persist:kayakmeet" } }); w.__test = true; return w.loadURL(o.url); },
        { preload: path.join(DESKTOP, "src", file), origin: originArg, url: `${OTHER}/rogue` });
      const p = await waiting; await p.waitForLoadState("load"); return p;
    };
    const closeTests = () => app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) if (w.__test) w.destroy(); });
    const r1 = await rogue("preload.js", MEET);
    const seen = await r1.evaluate(async () => ({ bridge: typeof window.kayakDesktop, ui: typeof window.kayakUi, require: typeof window.require, mark: document.documentElement.dataset.desktop || "",
      notif: (await navigator.permissions.query({ name: "notifications" })).state, ask: await Notification.requestPermission(), media: await navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(() => "allowed", (e) => e.name),
      geo: (await navigator.permissions.query({ name: "geolocation" })).state }));
    ok(seen.bridge === "undefined" && seen.ui === "undefined" && seen.require === "undefined" && seen.mark === "", "another site at the top of an app window gets no bridge either");
    ok(seen.notif === "denied" && seen.ask === "denied" && seen.media === "NotAllowedError" && seen.geo === "denied", `and every permission it asks for is refused: notifications ${seen.ask}, camera and microphone ${seen.media}`);
    const r3 = await rogue("ui-preload.js", MEET);
    ok((await r3.evaluate(() => typeof window.kayakUi)) === "undefined", "the Settings and picker bridge is not given to another site");
    await closeTests();

    // ------------------------------------------------------------------ messages from the wrong sender
    console.log("Messages from a page that is not Meet");
    // Worst case: suppose the bridge itself were handed to another site. The app must still refuse every message.
    const r2 = await rogue("preload.js", OTHER);
    const titleBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.__test).getTitle());
    const boundsBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.__test).getBounds());
    const refused = await r2.evaluate(async () => {
      const d = window.kayakDesktop; if (!d) return null;
      d.setBadge(7); d.attention(); d.notify({ title: "x", body: "y", path: "/app" }); d.meeting({ inMeeting: true, title: "Hijacked" }); d.mini(true);
      return { prefs: await d.prefs(), info: await d.app.info(), set: await d.app.set({ autoUpdate: false, closeToTray: false }), update: await d.app.update.check(), zoom: await d.app.zoom("in"), downloads: await d.app.downloads.list(),
        accounts: await d.app.accounts.list(), add: await d.app.accounts.add("Mine"), displays: await d.app.displays(), present: await d.app.present(1, "abc-defg-hij"), settings: await d.app.openDesktopSettings() };
    });
    await sleep(600);
    ok(refused !== null, "(the test page really was holding a working bridge)");
    ok(refused && refused.prefs === null && refused.info === null && refused.set === null && refused.update === null && refused.downloads === null && refused.accounts === null && refused.add === null && refused.settings === null && same(refused.displays, []) && refused.present === false && refused.zoom === 1,
      "every request from the other site is refused: preferences, app details, settings, updates, downloads, accounts, displays, presenting");
    const after = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((v) => !v.__test); return { title: w.getTitle(), bounds: w.getBounds(), count: BrowserWindow.getAllWindows().filter((v) => !v.__test).length, zoom: BrowserWindow.getAllWindows().find((v) => v.__test).webContents.getZoomFactor() }; });
    ok(after.title === titleBefore && same(after.bounds, boundsBefore) && after.count === 1 && after.zoom === 1, "and nothing it sent took effect: no meeting state, no mini window, no Settings window, no zoom");
    const still = await main.evaluate(async () => (await window.kayakDesktop.app.info()));
    ok(still.autoUpdate === true && still.closeToTray === true, "the settings it tried to change are unchanged");
    await closeTests();

    // ------------------------------------------------------------------ what Meet may send
    console.log("What a message from Meet may contain");
    await main.evaluate(() => window.kayakDesktop.meeting({ inMeeting: true, title: "Board review" }));
    const mainTitle = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
    ok(!!(await until(async () => (await mainTitle()) === "Board review · Meet by Kayak")), "a well-formed message from Meet is accepted (the window takes the meeting's name)");
    await main.evaluate(() => window.kayakDesktop.meeting({ inMeeting: true, title: "T".repeat(20000) }));
    await sleep(400);
    ok((await mainTitle()) === "Board review · Meet by Kayak", "a message far larger than any real one is dropped whole");
    await main.evaluate(() => window.kayakDesktop.meeting({ inMeeting: false, title: "" }));
    const odd = await main.evaluate(async () => {
      const d = window.kayakDesktop, a0 = await d.app.accounts.list();
      return { removed: await d.app.accounts.remove("../../../outside"), switched: await d.app.accounts.switch("../x"), renamed: await d.app.accounts.rename("nope", "x"), a0, zoom: await d.app.zoom("sideways"), open: await d.app.downloads.open("../../etc/passwd"),
        present: await d.app.present(1, "../../login?x="), set: await d.app.set({ updateChannel: "nightly", server: "https://example.com", __proto__: { polluted: true } }) };
    });
    ok(same(odd.removed, odd.a0) && same(odd.switched, odd.a0) && same(odd.renamed, odd.a0) && odd.a0.accounts.length === 1, "an account name the app did not create is ignored (nothing is removed, switched or renamed)");
    ok(!fs.existsSync(path.join(tmp, "outside")) && !fs.existsSync(path.join(tmp, "data", "outside")), "and no storage is touched outside the app's own folder");
    ok(odd.zoom === 1 && odd.open === null && odd.present === true && (await windows()).length === 1, "an unknown zoom direction, download or room name does nothing");
    ok(odd.set.updateChannel === "latest" && odd.set.server === undefined && odd.set.polluted === undefined && (await app.evaluate(() => ({}).polluted)) === undefined, "a setting that does not exist or has a value of the wrong kind is not stored");

    // ------------------------------------------------------------------ permissions for Meet
    console.log("Permissions for Meet itself");
    // On a Mac the system itself asks a person before a camera, microphone or screen is used, and nobody is
    // there to answer in an automated run: those two parts are done by hand (RELEASE.md, section 5).
    const byHand = process.platform === "darwin";
    const mine = await main.evaluate(async (skipMedia) => ({ notif: (await navigator.permissions.query({ name: "notifications" })).state, ask: await Notification.requestPermission(),
      media: skipMedia ? "allowed:2" : await navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then((s) => { const n = s.getTracks().length; s.getTracks().forEach((t) => t.stop()); return `allowed:${n}`; }, (e) => e.name),
      geo: (await navigator.permissions.query({ name: "geolocation" })).state, midi: await navigator.requestMIDIAccess?.({ sysex: true }).then(() => "allowed", (e) => e.name) }), byHand);
    ok(mine.notif === "granted" && mine.ask === "granted" && mine.media === "allowed:2", `Meet gets what it needs: notifications ${mine.ask}${byHand ? "" : `, camera and microphone ${mine.media} (stand-in devices)`}`);
    if (byHand) console.log("  note  camera and microphone for Meet were NOT TESTED here: macOS asks a person first");
    ok(mine.geo === "denied" && mine.midi !== "allowed", `and nothing it does not need: location ${mine.geo}, MIDI ${mine.midi}`);

    // ------------------------------------------------------------------ the app's own screens
    console.log("The app's own screens");
    const settingsOpened = app.waitForEvent("window");
    await main.evaluate(() => window.kayakDesktop.app.openDesktopSettings());
    const settings = await settingsOpened; await settings.waitForLoadState("load");
    ok(settings.url() === "kayak-app://ui/settings.html", "Settings opens from the app's own address, not from a file");
    const st = await settings.evaluate(async () => {
      const keys = (o) => Object.keys(o).sort().join(",");
      const s = document.createElement("script"); s.textContent = "window.__inline = 1"; document.head.append(s);
      const got = await window.kayakUi.settings.get();
      const set = await window.kayakUi.settings.set({ theme: "neon", joinMuted: true, bogus: 1, accounts: [{ id: "../x", label: "x" }], meetingReminderMinutes: 1e9 });
      return { ui: keys(window.kayakUi), settings: keys(window.kayakUi.settings), desktop: typeof window.kayakDesktop, require: typeof window.require, inline: window.__inline ?? null, server: got.server, rendered: document.querySelectorAll("#nav button, #nav a").length,
        theme: set.theme, joinMuted: set.joinMuted, bogus: set.bogus ?? null, accounts: set.accounts.length, reminder: set.meetingReminderMinutes, fetched: await fetch("https://example.invalid/").then(() => "ok", () => "blocked") };
    });
    ok(st.ui === "checkUpdates,open,platform,settings" && st.settings === "clearCache,get,reset,set,signOut" && st.desktop === "undefined" && st.require === "undefined", "Settings gets its own small bridge: no screen list, no Meet bridge, no Node.js");
    ok(st.inline === null && st.fetched === "blocked", "its content security policy stops inline script and any connection out");
    ok(st.server === MEET && st.rendered > 0, "the Settings screen loads its settings and draws");
    ok(st.theme === "system" && st.joinMuted === true && st.bogus === null && st.accounts === 0 && st.reminder === 5, "Settings can change a real setting; unknown settings and wrong values are ignored");
    const own = await app.evaluate(async ({ session }) => { const get = async (u) => { try { const r = await session.defaultSession.fetch(u); return { status: r.status, csp: r.headers.get("content-security-policy") || "", sniff: r.headers.get("x-content-type-options") || "", type: r.headers.get("content-type") || "" }; } catch (e) { return { status: 0, error: String(e.message) }; } };
      const out = {}; for (const u of ["settings.html", "settings.js", "ui.css", "fonts/Archivo.woff2", "main.js", "preload.js", "guard.js", "store.js", "../package.json", "%2e%2e/package.json", "fonts/../main.js"]) out[u] = await get(`kayak-app://ui/${u}`); return out; });
    ok(own["settings.html"].status === 200 && /default-src 'none'/.test(own["settings.html"].csp) && own["settings.html"].sniff === "nosniff" && own["settings.js"].status === 200 && own["ui.css"].status === 200 && own["fonts/Archivo.woff2"].status === 200, "the app's screens, styles and fonts are served with a content security policy");
    ok(["main.js", "preload.js", "guard.js", "store.js", "../package.json", "%2e%2e/package.json", "fonts/../main.js"].every((u) => own[u].status === 404), `the app's own program files and anything outside the folder are not served (${["main.js", "../package.json"].map((u) => own[u].status).join(", ")})`);
    const n0 = (await opened()).length;
    await settings.evaluate(async () => { await window.kayakUi.open("file:///etc/passwd"); await window.kayakUi.open("javascript:alert(1)"); await window.kayakUi.open("ms-settings:privacy"); await window.kayakUi.open("https://www.kayaksa.com/legal#privacy"); });
    const o1 = await opened();
    ok(o1.length === n0 + 1 && o1[o1.length - 1] === "https://www.kayaksa.com/legal#privacy", "from Settings only a web link reaches the browser; a file, a script or a system address does not");
    await settings.evaluate((u) => { location.href = u; }, `${OTHER}/landing`).catch(() => {});
    await sleep(500);
    ok(settings.url() === "kayak-app://ui/settings.html", "the Settings window cannot be sent anywhere else");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("settings.html"))?.close());

    // The screen-share picker: opened by the app when Meet asks to share, and the only page that may list the screens.
    if (byHand) console.log("  note  the screen-share picker was NOT TESTED here: macOS asks a person first, and uses its own picker from macOS 15");
    const pickerOpened = byHand ? null : app.waitForEvent("window", { timeout: 15_000 }).catch(() => null);
    await main.evaluate(() => { window.__share = "waiting"; document.getElementById("share").onclick = () => navigator.mediaDevices.getDisplayMedia({ video: true }).then((s) => { window.__share = `sharing:${s.getVideoTracks().length}`; s.getTracks().forEach((t) => t.stop()); }, (e) => { window.__share = e.name; }); });
    if (!byHand) await main.click("#share");
    const picker = await pickerOpened;
    if (byHand) { /* by hand */ } else if (picker) {
      await picker.waitForLoadState("load");
      const pk = await picker.evaluate(async () => ({ ui: Object.keys(window.kayakUi).sort().join(","), sources: (await window.kayakUi.sources()).map((s) => ({ id: s.id, kind: s.kind, thumb: String(s.thumb).slice(0, 22) })) }));
      ok(picker.url() === "kayak-app://ui/picker.html" && pk.ui === "pick,platform,sources", "asking to share opens the app's own picker, with a bridge for choosing and nothing else");
      ok(pk.sources.length >= 1 && pk.sources.every((s) => /^(screen|window):/.test(s.id)), `the picker, and only the picker, is shown what can be shared (${pk.sources.length} found here)`);
      await picker.evaluate(() => window.kayakUi.pick({ id: "screen:0:0; anything", audio: true })).catch(() => {});
      ok(!!(await until(async () => (await main.evaluate(() => window.__share)) !== "waiting", 10_000)) && !/^sharing/.test(await main.evaluate(() => window.__share)), `a choice that is not one of the listed screens shares nothing (${await main.evaluate(() => window.__share)})`);
      const again = app.waitForEvent("window", { timeout: 15_000 }).catch(() => null);
      await main.evaluate(() => { window.__share = "waiting"; }); await main.click("#share");
      const picker2 = await again;
      if (picker2) {
        await picker2.waitForLoadState("load");
        await picker2.evaluate(async () => { const s = (await window.kayakUi.sources()).find((v) => v.kind === "screen"); await window.kayakUi.pick({ id: s.id, audio: false }); }).catch(() => {});
        const shared = await until(async () => { const v = await main.evaluate(() => window.__share); return v !== "waiting" ? v : null; }, 15_000);
        ok(shared === "sharing:1", `choosing a listed screen starts the share for Meet (${shared})`);
        await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setAlwaysOnTop(false); });
      } else ok(false, "the picker opens a second time");
    } else ok(false, "asking to share opens the app's own picker");
    await main.evaluate(() => window.kayakDesktop.mini(false));

    // The offline screen, by taking the stand-in server away.
    await new Promise((r) => { meet.srv.closeAllConnections?.(); meet.srv.close(r); });
    await main.evaluate(() => location.reload()).catch(() => {});
    ok(!!(await until(() => main.url().startsWith("kayak-app://ui/offline.html"), 20_000)), "when the server cannot be reached the app shows its own offline screen");
    await main.waitForLoadState("load").catch(() => {});
    const off = await main.evaluate(() => ({ ui: Object.keys(window.kayakUi || {}).sort().join(","), desktop: typeof window.kayakDesktop, back: new URLSearchParams(location.search).get("back") }));
    ok(off.ui === "openSettings,platform,retry" && off.desktop === "undefined" && off.back === `${MEET}/app`, "the offline screen can only try again or open Settings");
    await main.evaluate((u) => window.kayakUi.retry(u), `${OTHER}/landing`).catch(() => {});
    const back = await until(() => { const u = main.url(); return u.startsWith("kayak-app://ui/offline.html") && new URL(u).searchParams.get("back") === `${MEET}/app` ? u : null; }, 20_000);
    ok(!!back && !(await windows()).some((u) => u.startsWith(OTHER)), "and \"try again\" only ever returns to Meet, whatever address it is given");
  } catch (e) {
    fail++; failed.push(`stopped early: ${e.message}`); console.log(`  FAIL  the run stopped early: ${String(e.stack || e.message).split("\n").slice(0, 5).join(" | ")}`);
  } finally {
    clearTimeout(watchdog);
    await app.evaluate(({ app }) => { app.exit(0); }).catch(() => {});
    await Promise.race([app.close().catch(() => {}), sleep(5000)]);
    other.srv.closeAllConnections?.(); other.srv.close(); meet.srv.close(() => {});
    x?.stop?.();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  const where = { linux: "Linux", win32: "Windows", darwin: "macOS" }[process.platform] || process.platform;
  console.log(`\n${pass} passed, ${fail} failed.`);
  if (fail) { for (const f of failed) console.log(`  - ${f}`); console.log("FAIL"); process.exit(1); }
  console.log(`PASS – ACTUAL EXECUTION (${where}, unsigned development run${process.platform === "linux" ? "; not Windows or macOS" : ""}; the server was a local stand-in, the camera and microphone were stand-in devices; fuses, signing, installing and updating are not covered by this run)`);
  if (sandbox !== "on") console.log(`Note: Chromium's sandbox was ${sandbox}.`);
  process.exit(0);
}
main().catch((e) => { console.log(`FAIL  ${e.stack || e.message}`); process.exit(1); });
