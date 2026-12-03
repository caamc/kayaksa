// A tour of every screen, on a computer and on a phone, with real-looking content: the public pages
// (product, download, sign-in, cast), the workspace (conversations, tasks, files, calls, meetings, to-do,
// planner, Kayakers, settings) and the signed-in tools (self-test, Studio). On each: no script errors,
// nothing wider than the screen, every control has a name a screen reader can say, no missing files.
// Added in the December 2026 quality review.
// Run with `npm run e2e -- meet-qc-tour` (add `--shots <folder>` to keep a picture of every screen).
import { BASE, UA, launch, ctx, employee, api, audit, shot, PHONE, ok, note, summary, sleep } from "./lib/meet.mjs";

const browser = await launch();
const errs = [];
const tag = Date.now().toString(36).slice(-4);

console.log("Public pages");
for (const [mode, opts] of [["desk", {}], ["phone", PHONE]]) {
  const c = await ctx(browser, opts); const p = await c.newPage();
  p.on("pageerror", (e) => errs.push(`${mode}: ${e.message}`));
  const bad = []; p.on("response", (r) => { if (r.status() >= 400 && !/\/api\/cast\/wait/.test(r.url())) bad.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  for (const [name, path] of [["product", "/"], ["download", "/download"], ["sign-in", "/login"], ["cast", "/cast"]]) {
    bad.length = 0;
    const resp = await p.goto(BASE + path, { waitUntil: "load" }); await sleep(1200);
    const a = await audit(p);
    await shot(p, `tour-${mode}-${name}`);
    ok(resp.status() === 200 && bad.length === 0, `${mode} ${name}: opens, with no missing files${bad.length ? ": " + [...new Set(bad)].slice(0, 6).join(", ") : ""}`);
    ok(a.sw <= a.iw + 1, `${mode} ${name}: nothing is wider than the screen${a.sw > a.iw + 1 ? ` (${a.sw}px in ${a.iw}px)` : ""}`);
    ok(a.unnamed.length === 0 && a.noAlt === 0, `${mode} ${name}: every control has a name and every image a description${a.unnamed.length ? ": " + a.unnamed.join(" | ") : ""}`);
    ok(a.h1 === 1 && /^en/.test(a.lang), `${mode} ${name}: one main heading and a language (h1=${a.h1})`);
    if (mode === "desk") {
      const h = resp.headers();
      ok(/default-src 'self'/.test(h["content-security-policy"] || "") && h["x-content-type-options"] === "nosniff" && h["x-frame-options"] === "DENY" && /max-age=\d+/.test(h["strict-transport-security"] || "") && !!h["referrer-policy"], `${name}: security headers are sent`);
    }
  }
  if (mode === "desk") {
    await p.goto(BASE + "/"); await sleep(800);
    const refs = await p.evaluate(() => [...new Set([...document.querySelectorAll("a[href], link[href], script[src], img[src], source[src], video[poster]")].map((e) => e.href || e.src || e.poster).filter((u) => u && u.startsWith(location.origin)).map((u) => u.split("#")[0]))]);
    const broken = [];
    for (const u of refs) { const r = await p.request.get(u, { headers: { "User-Agent": UA }, maxRedirects: 0 }).catch(() => null); if (!r || r.status() >= 400) broken.push(`${r?.status()} ${new URL(u).pathname}`); }
    ok(broken.length === 0, `product page: all ${refs.length} links and files on this site exist${broken.length ? ": " + broken.join(", ") : ""}`);
    const words = await p.evaluate(() => document.body.innerText);
    ok(!/end[- ]to[- ]end/i.test(words) && /Encrypted in transit/i.test(words), "the product page says what the encryption is (in transit), not more");
    // Two numbers are quoted, for two different things: languages recognised in speech, and languages captions
    // and messages can be read in. The second has to be what the language picker really offers.
    const offered = (await p.evaluate(async () => (await import("/assets/langs.js")).READ_IN)).length;
    ok(/75\+ languages recognised/.test(words) && /shown in over 100 languages/.test(words) && offered > 100, `"shown in over 100 languages" is true of the language picker (${offered} offered)`);
    const get = (path, headers = {}) => p.request.get(BASE + path, { headers: { "User-Agent": UA, ...headers } });
    const rg = await get("/assets/video/reveal.mp4", { Range: "bytes=0-99" });
    ok(rg.status() === 206 && rg.headers()["content-range"]?.startsWith("bytes 0-99/") && (await rg.body()).length === 100, "product videos answer byte-range requests (iPhone and Mac need them)");
    ok((await get("/assets/video/reveal.mp4", { Range: "bytes=999999999-" })).status() === 416, "an out-of-range video request is answered correctly");
    const robots = await (await get("/robots.txt")).text();
    ok(/Disallow: \//.test(robots) && /Allow: \/\$/.test(robots), "robots.txt keeps the app private and the product page public");
    ok(/noindex/.test((await get("/login")).headers()["x-robots-tag"] || ""), "sign-in and app pages ask search engines not to index them");
    ok((await get("/download/linux/app.yml")).status() === 404 && (await get("/download/mac/app.sh")).status() === 404, "downloads only serve installer files from the mac and win folders");
    for (const lib of ["jspdf.umd.min.js", "pptxgen.bundle.js", "svg2pdf.umd.min.js", "marked.umd.js", "purify.min.js"]) if ((await get(`/vendor/${lib}`)).status() === 200) bad.push(lib);
    ok((await get("/vendor/qrcode.js")).status() === 200 && bad.length === 0, `Meet serves only the one browser library it uses${bad.length ? " (also serving: " + bad.join(", ") + ")" : ""}`);
  }
  await c.close();
}

console.log("The workspace, with content");
const A = await employee(browser, "Anuj Agarwal", "anuj@kayaksa.com", { errs });
const R = await employee(browser, "Ria Mehta", "ria@kayaksa.com", { errs });
const ria = (await api(R, "/api/ws/boot")).j.me, anuj = (await api(A, "/api/ws/boot")).j.me;
const ch = (await api(A, "/api/ws/channels", "POST", { name: `Project Harbour ${tag}`, kind: "project", topic: "Forensic review for a listed client; weekly steering on Thursdays", due: "2027-01-15", private: true, members: [{ id: ria.id }] })).j.id;
const say = async (p, body, extra = {}) => (await api(p, `/api/ws/channels/${ch}/messages`, "POST", { body, ...extra })).j.id;
const m1 = await say(A, "Morning all. The draft findings are in the shared folder. **Please review by Thursday**; comments in thread.");
await say(R, "Reviewing now. One question on section 4: do we cite the bank statements or the ledger extract? See https://www.kayaksa.com/insights/dpdp-six-months-to-go for the format we used last time.");
await say(A, "Use the ledger extract, with the statement reference in a footnote.", { parent_id: m1 });
await say(A, "Steering moved to Friday 10:30", { announce: true, title: "Steering moved to Friday" });
await say(R, "A very long unbroken token to test wrapping: " + "Supercalifragilisticexpialidocious".repeat(6) + " https://example.com/" + "a".repeat(180));
await api(A, `/api/ws/messages/${m1}/pin`, "POST", { pin: true });
await api(R, `/api/ws/messages/${m1}/react`, "POST", { emoji: "👍" });
for (const [title, status, pr] of [["Reconcile vendor ledger with GST returns", "doing", "high"], ["Interview the finance controller", "todo", "urgent"], ["Draft section 4", "review", "normal"], ["Send data request list", "done", "low"]]) await api(A, `/api/ws/channels/${ch}/tasks`, "POST", { title, status, priority: pr, assignee: ria.id, due: "2026-12-10" });
await api(A, "/api/ws/todos", "POST", { text: "Call the audit committee chair", due: new Date().toISOString().slice(0, 10), priority: "high" });
await api(A, "/api/ws/todos", "POST", { text: "Deliver the interim report to the client", kind: "deliverable", due: "2026-12-12", channel_id: ch });
await api(A, "/api/ws/meetings", "POST", { channel_id: ch, title: "Harbour steering committee with a deliberately long meeting title to test wrapping", startsAt: new Date(Date.now() + 26 * 3600e3).toISOString(), duration: 45, invitees: ["client.cfo@example.com"] });
await api(A, "/api/ws/meetings", "POST", { title: "Partners' weekly", startsAt: new Date(Date.now() + 3 * 3600e3).toISOString() });
const call = (await api(R, "/api/wsx/calls", "POST", { to: [anuj.id] })).j; await sleep(300);
await api(A, `/api/wsx/calls/${call.id}/decline`, "POST", {});
await api(A, "/api/ws/kayakers", "POST", { kind: "board", title: "Harbour whiteboard" });
await api(A, "/api/wsx/profile", "PATCH", { name: "Anuj Agarwal", title: "Director", links: [{ label: "LinkedIn", url: "https://www.linkedin.com/company/kayaksa" }] });

const VIEWS = [["activity", "#activity"], ["conversation", `#c/${ch}`], ["tasks", `#c/${ch}/tasks`], ["files", `#c/${ch}/files`], ["calls", "#calls"], ["meetings", "#meetings"], ["to-do", "#todo"], ["planner", "#planner"], ["kayakers", "#kayakers"], ["settings", "#settings"], ["profile", "#settings/profile"], ["notifications", "#settings/notifications"], ["privacy", "#settings/privacy"]];
for (const [mode, opts] of [["desk", { viewport: { width: 1360, height: 860 } }], ["phone", PHONE], ["dark", { viewport: { width: 1360, height: 860 }, colorScheme: "dark" }]]) {
  const c = await browser.newContext({ userAgent: UA, ...opts, storageState: await A.context().storageState() });
  const p = await c.newPage(); p.on("pageerror", (e) => errs.push(`${mode}: ${e.message}`));
  for (const [name, hash] of VIEWS) {
    if (mode === "dark" && !["conversation", "meetings", "settings", "planner"].includes(name)) continue;
    await p.goto(`${BASE}/app${hash}`); await p.reload(); await p.waitForSelector(".rail"); await sleep(900);
    const a = await audit(p);
    await shot(p, `tour-${mode}-${name}`);
    ok(a.sw <= a.iw + 1, `${mode} ${name}: nothing is wider than the screen${a.sw > a.iw + 1 ? ` (${a.sw}px in ${a.iw}px)` : ""}`);
    ok(a.unnamed.length === 0, `${mode} ${name}: every control has a name a screen reader can say${a.unnamed.length ? ` (${a.unnamed.join(", ")})` : ""}`);
  }
  if (mode === "desk") {
    await p.goto(`${BASE}/app#meetings`); await p.reload(); await p.waitForSelector(".rail"); await sleep(900);
    const listed = await p.evaluate(() => document.querySelector("#main").innerText);
    ok(/Partners' weekly/.test(listed) && !/\bCall\b.*\bNow\b/.test(listed.replace(/\n/g, " ").slice(0, 400)), "the Meetings screen lists meetings, and not the call that was declined");
  }
  await c.close();
}

console.log("Signed-in tools");
for (const [name, path, sel] of [["self-test", "/selftest", "h1"], ["studio", "/studio", "h1, h2"]]) {
  await A.goto(BASE + path); await A.waitForSelector(sel, { timeout: 15000 }).catch(() => {}); await sleep(3500);
  const a = await audit(A);
  await shot(A, `tour-desk-${name}`, { fullPage: name === "self-test" });
  ok(a.sw <= a.iw + 1 && a.unnamed.length === 0, `${name}: fits the screen and every control has a name${a.unnamed.length ? ": " + a.unnamed.join(" | ") : ""}`);
}
await A.goto(BASE + "/selftest"); await sleep(4000);
const st = await A.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
note(`the self-test page reports (Kayak AI is the test stand-in here): ${st.slice(0, 500)}`);
const anon = await (await ctx(browser)).newPage();
await anon.goto(BASE + "/selftest"); ok(anon.url().includes("/login"), "the self-test asks signed-out visitors to sign in");
await anon.goto(BASE + "/studio"); ok(anon.url().includes("/login"), "Meet Studio asks signed-out visitors to sign in");

// The desktop app's downloads are switched on and off in one place, public/assets/desktop-release.js. These
// checks read the switch and expect what it says: paused (December 2026, while the app is rebuilt on a
// supported Electron) means no page offers a download and each says why; open means the buttons are back.
console.log("The desktop app's downloads");
{
  const c = await ctx(browser); const p = await c.newPage(); p.on("pageerror", (e) => errs.push(`downloads: ${e.message}`));
  await p.goto(BASE + "/download", { waitUntil: "load" }); await sleep(1200);
  const sw = await p.evaluate(async () => { const m = await import("/assets/desktop-release.js"); return { state: m.DESKTOP_DOWNLOADS, from: m.DESKTOP_SAFE_FROM, notice: m.DESKTOP_PAUSED_NOTICE, old: m.DESKTOP_OLD_APP_NOTICE }; });
  const paused = sw.state !== "open";
  const seen = (page) => page.evaluate(() => {
    const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    return { links: [...document.querySelectorAll('a[href^="/download/latest"]')].filter(vis).length,
      offers: [...document.querySelectorAll("a, button")].filter((e) => vis(e) && /get the desktop app|download for (windows|mac)|download the msi|download for arm|install on desktop/i.test(e.textContent)).map((e) => e.textContent.trim()),
      text: document.body.innerText.replace(/\s+/g, " ") };
  });
  const get = (path) => p.request.get(BASE + path, { headers: { "User-Agent": UA }, maxRedirects: 0 });
  const dl = await seen(p), rel = await (await get("/download/release.json")).json(), latest = await get("/download/latest/win");
  await shot(p, "tour-desk-download-switch");
  ok(/security/i.test(sw.notice) && /browser/i.test(sw.notice) && /every feature/i.test(sw.notice) && /installs? itself/i.test(sw.notice) && sw.notice.length < 260, "the pause notice says why, what to use meanwhile, and that the update will install itself");
  if (paused) {
    ok(dl.links === 0 && dl.offers.length === 0 && dl.text.includes(sw.notice) && /Use Meet in your browser/.test(dl.text), `while downloads are paused the download page offers none and shows the notice${dl.offers.length ? ": " + dl.offers.join(" | ") : ""}`);
    ok(rel.version === null && rel.paused === true && latest.status() === 302 && latest.headers().location === "/download", "the server offers none either: no release is reported and the \"latest\" links lead back to the notice");
    await p.goto(BASE + "/", { waitUntil: "load" }); await sleep(1200);
    const home = await seen(p);
    ok(home.links === 0 && home.offers.length === 0, `the product page does not offer the desktop app while it is paused${home.offers.length ? ": " + home.offers.join(" | ") : ""}`);
  } else {
    ok(rel.version ? dl.links >= 2 && !dl.text.includes(sw.notice) : /being prepared for release/.test(dl.text), "with downloads open the download page offers the installers, or says none is released yet");
    ok(rel.paused !== true && latest.status() === 302, "the server reports the release and the \"latest\" links answer");
  }
  ok((await get("/download/win/Meet-by-Kayak-Setup-1.1.0-x64.exe")).status() === 410 && (await get("/download/mac/Meet%20by%20Kayak-1.1.0-universal.dmg")).status() === 410 && (await get("/download/win/Meet-by-Kayak-Setup-1.1.0.msi")).status() === 410,
    "installers from before the rebuilt app are refused outright, whatever the switch says");
  ok((await get(`/download/win/Meet-by-Kayak-Setup-${sw.from}-x64.exe`)).status() === 404 && (await get("/download/win/latest.yml")).status() === 404 && (await get("/download/win/Meet-by-Kayak-Setup-1.1.0-x64.exe.blockmap")).status() === 404,
    "the rebuilt app's installers and the update files are not refused (there are none in this test's storage, so they are simply not found)");
  await c.close();

  // In the workspace, in a browser: the account menu and Settings follow the same switch.
  await A.goto(`${BASE}/app#settings/updates`); await A.reload(); await A.waitForSelector(".rail"); await sleep(900);
  const upd = await seen(A);
  await A.click("#meBtn"); await sleep(300);
  const menu = await seen(A);
  await A.keyboard.press("Escape");
  if (paused) ok(upd.offers.length === 0 && upd.text.includes(sw.notice) && menu.offers.length === 0, "in the workspace, Settings shows the same notice and neither it nor the account menu offers the desktop app");
  else ok(upd.offers.length === 1 && menu.offers.length >= 1, "in the workspace, Settings and the account menu offer the desktop app");

  // Inside a desktop app from before the rebuilt one: a one-line notice. Inside the rebuilt one: none.
  // (A stand-in for the app's bridge, window.kayakDesktop, in an ordinary browser: no desktop app runs here.)
  const bridge = (version) => { const f = () => {}; window.kayakDesktop = { platform: "win32", prefs: async () => ({}), setBadge: f, attention: f, notify: f, meeting: f, mini: f, onCommand: () => f,
    app: { info: async () => ({ version, autoUpdate: true, updateChannel: "latest", locked: [] }), set: async () => ({}), zoom: async () => 1, update: { check: async () => ({}), install: f, onStatus: () => f },
      downloads: { list: async () => [], open: f, show: f, cancel: f, clear: f, onChange: () => f }, accounts: { list: async () => ({ active: "main", accounts: [{ id: "main", label: "Main account" }] }) }, displays: async () => [], present: async () => true, openDesktopSettings: f } }; };
  for (const [version, expectNotice] of [["1.1.0", true], [sw.from, false]]) {
    const dc = await browser.newContext({ userAgent: `${UA} KayakMeetDesktop/${version}`, viewport: { width: 1360, height: 860 }, storageState: await A.context().storageState() });
    const dp = await dc.newPage(); dp.on("pageerror", (e) => errs.push(`desktop ${version}: ${e.message}`));
    await dp.addInitScript(bridge, version);
    await dp.goto(`${BASE}/app`); await dp.waitForSelector(".rail"); await sleep(1200);
    const bar = await dp.evaluate(() => { const b = document.querySelector(".deskbar"); return b ? { text: b.querySelector("span").textContent, lines: Math.round(b.querySelector("span").getBoundingClientRect().height / parseFloat(getComputedStyle(b).lineHeight)), button: b.querySelector("button").getAttribute("aria-label") } : null; });
    const a = await audit(dp);
    if (expectNotice) {
      await shot(dp, "tour-desk-old-desktop-app");
      ok(bar && bar.text === sw.old && bar.lines === 1 && !!bar.button && a.sw <= a.iw + 1 && a.unnamed.length === 0, `inside desktop app ${version} the workspace shows the one-line notice, with a named button to hide it${bar ? ` (${bar.lines} line)` : ""}`);
      ok(/security/i.test(sw.old) && /browser/i.test(sw.old) && /every feature/i.test(sw.old) && /installs? itself/i.test(sw.old), "it says the same: updated for security, use the browser meanwhile, the update installs itself");
      await dp.click(".deskbar button"); ok((await dp.locator(".deskbar").count()) === 0, "and it can be hidden");
    } else ok(bar === null, `inside the rebuilt desktop app (${version}) there is no such notice`);
    await dc.close();
  }
}

console.log("script errors:", errs.slice(0, 10));
ok(errs.length === 0, "no script errors on any screen");
await browser.close();
process.exit(summary());
