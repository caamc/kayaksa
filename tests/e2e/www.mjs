// End-to-end check of www.kayaksa.com against `wrangler dev` (default http://127.0.0.1:8701).
// `ai` and `vectorize` in apps/www/wrangler.jsonc need a Cloudflare account. Without one, start the site from a copy of
// that file without those two bindings (and with the D1 migrations applied); every check here passes without them.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import { mkdirSync } from "node:fs";
import { kayPlugChecks } from "./lib/www-kay-plugs.mjs";
const BASE = process.env.BASE || "http://127.0.0.1:8701";
const OUT = new URL("./out/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const fails = [];
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) fails.push(msg); };
const browser = await chromium.launch();
// Kayak Shield refuses "HeadlessChrome", so present as a normal browser.
const _nc = browser.newContext.bind(browser); browser.newContext = (o = {}) => _nc({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36", ...o });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource|503/.test(m.text())) errors.push(`console: ${m.text()}`); });

await page.goto(BASE + "/");
await page.waitForSelector("#main .hero, #main .page:not(.ssr)", { timeout: 15000 });
// The home title has carried the short name "Kayak SA" since the brand-signals change; the server and the page script must agree on it.
const HOME_TITLE = "Kayak Strategic Advisors (Kayak SA) | Advisory in Mumbai and Thane";
const sent = ((await (await page.request.get(BASE + "/")).text()).match(/<title>(.*?)<\/title>/) || [])[1];
check((await page.title()) === HOME_TITLE && sent === HOME_TITLE, "home renders");
await page.waitForTimeout(800);
await page.screenshot({ path: OUT + "www-home.png" });
// navigation uses real paths
await page.click('.mainnav [data-sec="services"], .mainnav a[href="/services"]').catch(() => {});
const svcLink = await page.$('a[href="/services/crisis-resilience"]');
check(!!svcLink, "links are real paths");
await page.goto(BASE + "/#crisis-resilience");
await page.waitForFunction(() => location.pathname === "/services/crisis-resilience");
check(true, "old #links move to real paths");
await page.goto(BASE + "/tools/seecounter");
await page.waitForSelector("#cases .caselist .empty, #cases .case", { timeout: 10000 });
check(true, "SeeCounter case repository section loads");
await page.screenshot({ path: OUT + "www-seecounter.png", fullPage: false });
// contact form
await page.goto(BASE + "/contact");
await page.waitForSelector("#contactForm");
await page.fill("#f-name", "Rohan Mehta"); await page.fill("#f-org", "Example Industries"); await page.fill("#f-email", "rohan@example.com");
await page.fill("#f-msg", "We need a vendor risk review before our audit."); await page.check("#f-consent");
await page.waitForTimeout(2600);
await page.click("#contactForm button[type=submit]");
await page.waitForSelector(".form-ok", { timeout: 10000 });
check((await page.textContent(".form-ok")).includes("Rohan"), "contact form is saved");
// Kay
await page.waitForSelector(".kay-launch");
await page.click(".kay-launch");
await page.waitForSelector(".kay-panel:not([hidden]) .kay-msg.assistant");
check((await page.textContent(".kay-log")).includes("I'm Kay"), "Kay greets the visitor");
await page.screenshot({ path: OUT + "www-kay.png" });
// Kay shows her voice notice first and listens only once the visitor agrees (the decision is saved by /api/kay/voice/consent).
await page.click('[data-k="voice"]');
await page.waitForSelector('.kay-notice:not([hidden]) [data-n="yes"]');
check((await page.textContent(".kay-notice")).includes("Before you speak to Kay") && (await page.$eval(".kay-stage", (e) => e.hidden)), "Kay shows the voice notice before she listens");
const [agreed] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/kay/voice/consent")), page.click('.kay-notice [data-n="yes"]')]);
await page.waitForSelector(".kay-stage:not([hidden])", { timeout: 10000 }).catch(() => {});
check(agreed.status() === 200 && !(await page.$eval(".kay-stage", (e) => e.hidden)) && (await page.$eval(".kay-notice", (e) => e.hidden)), "Kay's voice stage opens once the notice is accepted");
await page.screenshot({ path: OUT + "www-kay-voice.png" });
await page.click('[data-k="text"]');
// SSR content for crawlers
const raw = await (await page.request.get(BASE + "/insights/growth-and-risk")).text();
check(raw.includes("<h1>Growth and risk are one decision</h1>") && raw.includes('"@type":"Article"'), "articles are server-rendered with structured data");
// The December 2026 articles: crawlers get each one with its sources, and the page shows the same number of
// sources, the date and the general-information notice.
const DEC = { "gst-e-invoicing-reverse-charge": ["E-invoicing reaches reverse charge on 1 January", 4], "uae-e-invoicing-three-changes": ["UAE e-invoicing: three changes before go-live", 6], "csr-draft-rules-what-counts": ["CSR: what the draft rules would stop counting", 2], "exporting-services-new-paperwork": ["Exporting services: the paperwork has changed", 3] };
for (const [id, [title, n]] of Object.entries(DEC)) {
  const sent = await (await page.request.get(`${BASE}/insights/${id}`)).text();
  const list = (sent.match(/<h2>Sources<\/h2><ul>(.*?)<\/ul><\/article>/s) || [])[1] || "";
  await page.goto(`${BASE}/insights/${id}`);
  await page.waitForSelector(".art-sources li a", { timeout: 10000 }).catch(() => {});
  const shown = await page.$$eval(".art-sources li a", (as) => as.map((a) => a.href));
  const note = (await page.textContent(".art-note").catch(() => "")) || "";
  check(sent.includes(`<h1>${title}</h1>`) && (list.match(/<li><a href="https:\/\//g) || []).length === n && shown.length === n && shown.every((h) => h.startsWith("https://")) && note.includes("Published 3 December 2026") && note.includes("General information, not legal advice"), `article "${title}" renders with its ${n} sources, for crawlers and on the page`);
}
// The December issue is a draft: its address leads to the released issue, and the sitemap lists the new articles but not the draft.
const draft = await page.request.get(BASE + "/confluence/2026-12", { maxRedirects: 0 });
const map = await (await page.request.get(BASE + "/sitemap.xml")).text();
check(draft.status() === 302 && /\/confluence\/2026-11$/.test(draft.headers().location || "") && !map.includes("/confluence/2026-12") && map.includes("/confluence/2026-11") && Object.keys(DEC).every((id) => map.includes(`/insights/${id}`)), "the draft December issue is not public, and the new articles are in the sitemap");
const nf = await page.request.get(BASE + "/no-such-page");
check(nf.status() === 404, "unknown pages return 404");
const h = (await page.request.get(BASE + "/")).headers();
check(h["permissions-policy"].includes("microphone=(self)") && h["content-security-policy"].includes("script-src 'self'"), "security headers allow the microphone only for this site");
// phone
const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
await m.goto(BASE + "/services/crisis-resilience");
await m.waitForTimeout(1200);
check(!(await m.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), "no sideways scroll on a phone");
await m.click(".kay-launch"); await m.waitForTimeout(500);
await m.screenshot({ path: OUT + "www-kay-mobile.png" });
// Kay with an AI connection and a teaching item from the staff portal; without them, as before (lib/www-kay-plugs.mjs).
await kayPlugChecks({ page, BASE, check });
check(errors.length === 0, `no browser errors${errors.length ? ": " + errors.slice(0, 5).join(" | ") : ""}`);
await browser.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nAll www checks passed");
