// Packages the app for THIS computer (unsigned, into a throw-away folder) and checks what only a packaged
// app can show: the fuses, and that the running program really ignores the ways a development build can
// be redirected or taken over. `npm run test:packaged`.
//
// It is Linux-only on purpose: it is the one system the developers' and reviewers' machines can run
// without a signing certificate. It is NOT evidence for Windows or macOS, it produces nothing that is
// shipped, and it does not cover signing, notarisation, the installer, automatic updates or the
// tamper check on app.asar (Electron enforces that on Windows and macOS only). Those are in RELEASE.md,
// and the workflow reads the fuses out of the real Windows and macOS builds with test/fuses.js.
//
// Nothing outside this computer is contacted: the app is started with every host name made unresolvable.
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { readFuses, WANT } = require("./fuses");

const DESKTOP = path.join(__dirname, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0; const failed = [];
function ok(cond, text) { if (cond) { pass++; console.log(`  ok    ${text}`); } else { fail++; failed.push(text); console.log(`  FAIL  ${text}`); } }
async function until(fn, ms = 15_000, step = 200) { const end = Date.now() + ms; for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() > end) return null; await sleep(step); } }
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const getJson = (url) => new Promise((resolve) => { const q = http.get(url, { timeout: 1500 }, (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } }); }); q.on("error", () => resolve(null)); q.on("timeout", () => { q.destroy(); resolve(null); }); });

async function main() {
  if (process.platform !== "linux") { console.log("NOT APPLICABLE: this check packages for Linux only. On Windows and macOS the workflow checks the real builds."); process.exit(0); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kayak-meet-packaged-"));
  const root = process.getuid() === 0;
  const as = root ? ["setpriv", "--reuid=65534", "--regid=65534", "--clear-groups"] : [];
  if (root) { fs.chownSync(tmp, 65534, 65534); fs.chmodSync(tmp, 0o711); }
  let xvfb = null;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    for (let n = 110; n < 130 && !xvfb; n++) {
      if (fs.existsSync(`/tmp/.X11-unix/X${n}`)) continue;
      const x = spawn("Xvfb", [`:${n}`, "-ac", "-screen", "0", "1280x800x24", "-nolisten", "tcp"], { stdio: "ignore" });
      x.on("error", () => {});
      if (await until(() => fs.existsSync(`/tmp/.X11-unix/X${n}`), 5000)) { xvfb = x; process.env.DISPLAY = `:${n}`; } else x.kill();
    }
    if (!xvfb) { console.log("BLOCKED: there is no display on this machine and Xvfb did not start."); process.exit(2); }
  }
  const running = new Set();
  const cleanup = () => { for (const p of running) { try { process.kill(-p.pid, "SIGKILL"); } catch {} } xvfb?.kill(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} };
  try {
    // ------------------------------------------------------------------ package it
    console.log("Packaging for Linux (unsigned, not for shipping)");
    const out = path.join(tmp, "dist");
    const b = spawnSync(process.execPath, [path.join(DESKTOP, "node_modules", "electron-builder", "cli.js"), "--linux", "dir", "--publish", "never", `-c.directories.output=${out}`], { cwd: DESKTOP, encoding: "utf8", env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" } });
    const unpacked = path.join(out, "linux-unpacked");
    const bin = fs.existsSync(unpacked) ? fs.readdirSync(unpacked).map((f) => path.join(unpacked, f)).find((f) => { try { return fs.statSync(f).isFile() && readFuses(f).length > 0 && !/chrome|crashpad|\.so/.test(path.basename(f)); } catch { return false; } }) : null;
    if (b.status !== 0 || !bin) { console.log(`BLOCKED: electron-builder could not package the app here.\n${String(b.stdout + b.stderr).split("\n").slice(-12).join("\n")}`); cleanup(); process.exit(2); }
    const res = path.join(unpacked, "resources");
    ok(fs.existsSync(path.join(res, "app.asar")) && !fs.existsSync(path.join(res, "app")), "the app's code is packed into app.asar");
    ok(/url: https:\/\/meet\.kayaksa\.com\/download\//.test(fs.readFileSync(path.join(res, "app-update.yml"), "utf8")), "the packaged app's update address is Kayak's own, over HTTPS");
    const listed = spawnSync(process.execPath, ["-e", `const a=require(${JSON.stringify(path.join(DESKTOP, "node_modules", "@electron", "asar"))});console.log(a.listPackage(${JSON.stringify(path.join(res, "app.asar"))}).join("\\n"))`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    ok(listed.some((f) => /src[\\/]main\.js$/.test(f)) && !listed.some((f) => /^[\\/]?(test|build|dist)[\\/]/.test(f.replace(/^[\\/]/, "")) || /RELEASE\.md|electron-builder\.yml|package-lock\.json/.test(f)), `only the app itself is packed: no tests, build scripts or release notes (${listed.filter((f) => !/node_modules/.test(f)).length} files of its own)`);
    const dev = listed.filter((f) => /node_modules[\\/](electron|electron-builder|playwright-core|app-builder-lib)[\\/]/.test(f));
    ok(dev.length === 0, "no build or test tool is packed into the app");

    // ------------------------------------------------------------------ fuses
    console.log("Fuses in the packaged program");
    const wires = readFuses(bin);
    for (const [name, want] of Object.entries(WANT)) if (want != null) ok(wires.length > 0 && wires.every((w) => w[name] === want), `${name} is ${want}${name === "enableEmbeddedAsarIntegrityValidation" ? " (set here too, but Electron only enforces it on Windows and macOS)" : ""}`);

    // ------------------------------------------------------------------ behaviour
    console.log("What the packaged program does");
    if (root) spawnSync("chmod", ["-R", "a+rX", out]);
    const home = path.join(tmp, "home"); fs.mkdirSync(home); if (root) fs.chownSync(home, 65534, 65534);
    const start = (args, env = {}, exe = bin) => {
      const e = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, ...env }; if (!("NODE_OPTIONS" in env)) delete e.NODE_OPTIONS;
      for (const k of Object.keys(e)) if (/^(https?|all|no)_proxy$/i.test(k)) delete e[k]; // straight to the (unresolvable) names, never through a proxy
      const rules = args.find((x) => x.startsWith("--host-resolver-rules="));
      const cmd = [...as, exe, ...args.filter((x) => x !== rules), `--host-resolver-rules=${rules ? rules.split("=")[1] + ", " : ""}MAP * ~NOTFOUND`];
      const p = spawn(cmd[0], cmd.slice(1), { env: e, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      p.out = ""; p.stdout.on("data", (d) => (p.out += d)); p.stderr.on("data", (d) => (p.out += d)); running.add(p);
      p.stop = async () => { try { process.kill(-p.pid, "SIGKILL"); } catch {} running.delete(p); await sleep(400); };
      return p;
    };
    let n = 0; const data = () => `--user-data-dir=${path.join(home, `data-${++n}`)}`;

    // 1. A local stand-in server is offered through the developer's variable. The packaged app must not go there:
    //    it goes for meet.kayaksa.com, which for this test is pointed at a listener on this machine that only
    //    records who was asked for (the name is sent in clear at the start of an HTTPS connection) and hangs up.
    let hits = 0, asked = ""; const standIn = http.createServer((_q, r) => { hits++; r.end("<title>Stand-in</title>"); }); await new Promise((r) => standIn.listen(0, "127.0.0.1", r));
    const trap = net.createServer((sock) => { sock.once("data", (d) => { asked += d.toString("latin1"); sock.destroy(); }); sock.on("error", () => {}); }); await new Promise((r) => trap.listen(0, "127.0.0.1", r));
    const cdp = await freePort();
    const a1 = start([data(), `--remote-debugging-port=${cdp}`, `--host-resolver-rules=MAP meet.kayaksa.com 127.0.0.1:${trap.address().port}`], { KAYAK_MEET_URL: `http://127.0.0.1:${standIn.address().port}` });
    const went = await until(() => asked.includes("meet.kayaksa.com"), 30_000);
    await sleep(1500);
    ok(!!went && hits === 0, `the packaged app ignores KAYAK_MEET_URL: it asked for https://meet.kayaksa.com and never touched the stand-in${went ? "" : " :: " + a1.out.slice(-300)}`);
    ok((await getJson(`http://127.0.0.1:${cdp}/json/list`)) === null && !/DevTools listening/.test(a1.out), "--remote-debugging-port opens nothing: the pages of the packaged app cannot be driven from outside");
    await a1.stop(); standIn.close(); trap.close();

    // 2. ELECTRON_RUN_AS_NODE must not turn the program into Node.js.
    const marker = path.join(home, "ran-as-node"); const script = path.join(home, "probe.js");
    fs.writeFileSync(script, `require("fs").writeFileSync(${JSON.stringify(marker)}, "x"); console.log("RAN-AS-NODE");`); if (root) fs.chownSync(script, 65534, 65534);
    const a2 = start([script, data()], { ELECTRON_RUN_AS_NODE: "1" });
    await sleep(6000);
    ok(!fs.existsSync(marker) && !/RAN-AS-NODE/.test(a2.out), "ELECTRON_RUN_AS_NODE does not turn the app into Node.js (the probe script did not run)");
    await a2.stop();

    // 3. NODE_OPTIONS must be ignored.
    const marker3 = path.join(home, "node-options-ran"); const pre = path.join(home, "preload-probe.js");
    fs.writeFileSync(pre, `require("fs").writeFileSync(${JSON.stringify(marker3)}, "x");`); if (root) fs.chownSync(pre, 65534, 65534);
    const a3 = start([data()], { NODE_OPTIONS: `--require=${pre}` });
    await sleep(6000);
    ok(!fs.existsSync(marker3), "NODE_OPTIONS is ignored (the script it named did not run)");
    await a3.stop();

    // 4. --inspect must not open a debugger on the main program.
    const ins = await freePort();
    const a4 = start([`--inspect=${ins}`, data()]);
    await sleep(6000);
    ok((await getJson(`http://127.0.0.1:${ins}/json/list`)) === null && !/Debugger listening/.test(a4.out), "--inspect opens no debugger");
    await a4.stop();

    // 5. Code outside app.asar must never be loaded: take app.asar away and leave an "app" folder in its place.
    const copy = path.join(tmp, "copy"); spawnSync("cp", ["-a", unpacked, copy]);
    const cres = path.join(copy, "resources"), marker5 = path.join(home, "loose-code-ran");
    fs.renameSync(path.join(cres, "app.asar"), path.join(cres, "app.asar.away")); fs.mkdirSync(path.join(cres, "app"));
    fs.writeFileSync(path.join(cres, "app", "package.json"), JSON.stringify({ name: "x", version: "1.0.0", main: "main.js" }));
    fs.writeFileSync(path.join(cres, "app", "main.js"), `require("fs").writeFileSync(${JSON.stringify(marker5)}, "x"); process.exit(0);`);
    if (root) spawnSync("chmod", ["-R", "a+rX", copy]);
    const a5 = start([data()], {}, path.join(copy, path.basename(bin)));
    await sleep(6000);
    ok(!fs.existsSync(marker5), "with app.asar missing, the program does not fall back to loose code beside it");
    await a5.stop();
  } catch (e) {
    fail++; failed.push(`stopped early: ${e.message}`); console.log(`  FAIL  stopped early: ${String(e.stack || e).split("\n").slice(0, 4).join(" | ")}`);
  } finally { cleanup(); }
  console.log(`\n${pass} passed, ${fail} failed.`);
  if (fail) { for (const f of failed) console.log(`  - ${f}`); console.log("FAIL"); process.exit(1); }
  console.log("PASS – ACTUAL EXECUTION (Linux, packaged but unsigned, built on this machine; not Windows or macOS; app.asar tamper checking, signing, installing and updating are not covered)");
  process.exit(0);
}
main().catch((e) => { console.log(`FAIL  ${e.stack || e.message}`); process.exit(1); });
