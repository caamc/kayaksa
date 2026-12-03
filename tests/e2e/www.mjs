// End-to-end check of www.kayaksa.com against `wrangler dev` (default http://127.0.0.1:8701).
// `ai` and `vectorize` in apps/www/wrangler.jsonc need a Cloudflare account. Without one, start the site from a copy of
// that file without those two bindings (and with the D1 migrations applied); every check here passes without them.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
// The December 2026 articles. The owner held them back on 3 December 2026 until a second reader has checked their
// facts. While apps/www/content/held/2026-12-articles.json exists, each one's address must answer "not found" and
// nothing the site sends may name it. Once they are restored (node scripts/held-articles.mjs restore
// 2026-12-articles), each must again be sent to crawlers with its sources and show the same number of sources,
// the date and the general-information notice on the page.
const HELD_FILE = new URL("../../apps/www/content/held/2026-12-articles.json", import.meta.url);
const HELD = existsSync(HELD_FILE) ? JSON.parse(readFileSync(HELD_FILE, "utf8")).articles.map((x) => x.article.id) : [];
const map = await (await page.request.get(BASE + "/sitemap.xml")).text();
// Everything a visitor, a search engine or an AI assistant is sent that lists articles: the sitemap (IndexNow is fed
// from it), the summary for AI assistants, and the home and Insights pages with the site data they carry.
const lists = [map, ...(await Promise.all(["/llms.txt", "/", "/insights"].map(async (p) => (await page.request.get(BASE + p)).text())))];
await page.goto(BASE + "/insights");
await page.waitForSelector("#lib .acard", { timeout: 10000 });
const library = (await page.textContent("#lib")) + " " + (await page.$$eval("#lib a", (as) => as.map((a) => a.getAttribute("href")).join(" ")));
const DEC = { "gst-e-invoicing-reverse-charge": ["E-invoicing reaches reverse charge on 1 January", 4], "uae-e-invoicing-three-changes": ["UAE e-invoicing: three changes before go-live", 6], "csr-draft-rules-what-counts": ["CSR: what the draft rules would stop counting", 2], "exporting-services-new-paperwork": ["Exporting services: the paperwork has changed", 3] };
for (const [id, [title, n]] of Object.entries(DEC)) {
  const answer = await page.request.get(`${BASE}/insights/${id}`);
  const sent = await answer.text();
  if (HELD.includes(id)) {
    await page.goto(`${BASE}/insights/${id}`);
    await page.waitForSelector("#main .page:not(.ssr), #main .hero", { timeout: 10000 }).catch(() => {});
    const onPage = (await page.textContent("body")) || "";
    check(answer.status() === 404 && !sent.includes(title) && !onPage.includes(title) && lists.every((t) => !t.includes(id) && !t.includes(title)) && !library.includes(id) && !library.includes(title), `held article "${title}" is not served: its address answers "not found", and no page, list, sitemap or summary names it`);
    continue;
  }
  const list = (sent.match(/<h2>Sources<\/h2><ul>(.*?)<\/ul><\/article>/s) || [])[1] || "";
  await page.goto(`${BASE}/insights/${id}`);
  await page.waitForSelector(".art-sources li a", { timeout: 10000 }).catch(() => {});
  const shown = await page.$$eval(".art-sources li a", (as) => as.map((a) => a.href));
  const note = (await page.textContent(".art-note").catch(() => "")) || "";
  check(sent.includes(`<h1>${title}</h1>`) && (list.match(/<li><a href="https:\/\//g) || []).length === n && shown.length === n && shown.every((h) => h.startsWith("https://")) && note.includes("Published 3 December 2026") && note.includes("General information, not legal advice"), `article "${title}" renders with its ${n} sources, for crawlers and on the page`);
}
// What Kay is told is built from the same data: she must not know a held article either.
if (HELD.length) {
  const { buildSync } = createRequire(import.meta.url)("esbuild");
  const out = join(tmpdir(), `kay-held-${process.pid}.mjs`);
  buildSync({ entryPoints: [new URL("../../apps/www/src/kay.ts", import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  const K = (await import(out)).kayKnowledge(JSON.parse(readFileSync(new URL("../../apps/www/src/site-data.json", import.meta.url), "utf8")));
  rmSync(out, { force: true });
  check(K.includes("[/insights/dpdp-six-months-to-go]") && HELD.every((id) => !K.includes(id) && !K.includes(DEC[id][0])), "Kay is told about the published articles and nothing about the held ones");
}
// The December issue is a draft: its address leads to the released issue, a made-up preview code opens nothing, and
// the sitemap lists the draft nowhere and only those December articles that are not held.
const draft = await page.request.get(BASE + "/confluence/2026-12", { maxRedirects: 0 });
const guess = await page.request.get(BASE + "/confluence/2026-12?preview=" + "0".repeat(48), { maxRedirects: 0 });
check(draft.status() === 302 && /\/confluence\/2026-11$/.test(draft.headers().location || "") && guess.status() === 404 && !(await guess.text()).includes("CONFLUENCE") && !map.includes("/confluence/2026-12") && map.includes("/confluence/2026-11") && Object.keys(DEC).every((id) => map.includes(`/insights/${id}`) === !HELD.includes(id)), "the draft December issue is not public, and the sitemap lists only the December articles that are not held");
const nf = await page.request.get(BASE + "/no-such-page");
check(nf.status() === 404, "unknown pages return 404");
const h = (await page.request.get(BASE + "/")).headers();
check(h["permissions-policy"].includes("microphone=(self)") && h["content-security-policy"].includes("script-src 'self'"), "security headers allow the microphone only for this site");
// Kayak Solutions: six are listed; the four that are not open yet carry the Coming Soon tag (one field in site-data.json).
const SIX = ["sayusnow", "seecounter", "nexapair", "docuvow", "meet", "graphiq"], SOON = ["seecounter", "docuvow", "meet", "graphiq"];
const TOOLS = JSON.parse(readFileSync(new URL("../../apps/www/src/site-data.json", import.meta.url), "utf8")).tools;
check(SIX.join() === TOOLS.map((t) => t.id).join() && SOON.join() === TOOLS.filter((t) => t.status === "soon").map((t) => t.id).join(), "the data lists six solutions and marks four as coming soon");
await page.goto(BASE + "/solutions");
await page.waitForSelector(".tgrid a.tcard");
const cards = await page.$$eval(".tgrid a.tcard", (a) => a.map((x) => ({ id: new URL(x.href).pathname.split("/").pop(), soon: !!x.querySelector(".soon-tag"), tag: x.querySelector(".soon-tag")?.textContent || "", text: x.textContent })));
check(cards.map((x) => x.id).join() === SIX.join(), `the solutions page lists the six solutions (${cards.map((x) => x.id).join(", ")})`);
check(cards.filter((x) => x.soon).map((x) => x.id).join() === SOON.join() && cards.filter((x) => x.soon).every((x) => x.tag === "Coming Soon"), `Coming Soon is on exactly four cards (${cards.filter((x) => x.soon).map((x) => x.id).join(", ")})`);
await page.screenshot({ path: OUT + "www-solutions.png", fullPage: true });
await page.goto(BASE + "/");
await page.waitForSelector(".tgrid a.tcard");
const menu = await page.$$eval(".mega-tools a:not(.textlink)", (a) => a.map((x) => [new URL(x.href).pathname.split("/").pop(), !!x.querySelector(".soon-tag")]));
check((await page.$$(".tgrid a.tcard")).length === 6 && menu.map((x) => x[0]).join() === SIX.join() && menu.filter((x) => x[1]).map((x) => x[0]).join() === SOON.join(), "the home page and the Services menu list the same six, with the same four tags");
// NexaPair: one link for India (nexapair.com) and one for the UAE and other GCC countries (nexapair.ae), and nothing that says a site is still to come
await page.goto(BASE + "/solutions/nexapair");
await page.waitForSelector(".phero h1");
const np = await page.$$eval(".phero .ctas a[target=_blank]", (a) => a.map((x) => [x.textContent.trim(), x.href]));
check(np.length === 2 && /^India: nexapair\.com/.test(np[0][0]) && np[0][1] === "https://www.nexapair.com/" && /^UAE and other GCC countries: nexapair\.ae/.test(np[1][0]) && np[1][1] === "https://www.nexapair.ae/", `NexaPair links to its India site and its UAE and GCC site (${np.map((x) => x.join(" -> ")).join("; ")})`);
check(!(await page.$(".phero .soon-tag")) && !/coming soon/i.test(await page.textContent(".phero")) && !!(await page.$('.phero .ctas a:has-text("Request a demo")')), "NexaPair is live: no tag, no 'coming soon', and a demo can be requested");
await page.screenshot({ path: OUT + "www-nexapair.png" });
await page.goto(BASE + "/solutions/sayusnow");
await page.waitForSelector(".phero h1");
check(!(await page.$(".phero .soon-tag")) && !!(await page.$('.phero .ctas a:has-text("Request a demo")')), "SayUsNow is live: no tag, and a demo can be requested");
// each Coming Soon solution has its own page: one main heading, the tag, no demo or sign-in, and a link to its own site where it has one
for (const [id, name, site] of [["meet", "Meet by Kayak", "https://meet.kayaksa.com/"], ["graphiq", "GraphIQ", "https://graphiq.kayaksa.com/"], ["seecounter", "SeeCounter", ""], ["docuvow", "DocuVow", ""]]) {
  await page.goto(`${BASE}/solutions/${id}`);
  await page.waitForSelector(".phero h1");
  const s = await page.evaluate(() => ({ h1: [...document.querySelectorAll("h1")].map((h) => h.textContent), tag: document.querySelector(".phero .soon-tag")?.textContent || "", main: [...document.querySelectorAll("#main a, #main button")].map((x) => x.textContent.trim()).join(" | "), out: [...document.querySelectorAll(".phero .ctas a[target=_blank]")].map((a) => a.href), logo: !!document.querySelector(".phero .tplate svg.lgo") }));
  check(s.h1.length === 1 && s.h1[0] === name && s.tag === "Coming Soon" && s.logo, `${name} has its own page with one main heading, its logo and the Coming Soon tag`);
  check(!/Request a demo|Sign in|Buy now|Start free/i.test(s.main) && (site ? s.out.join() === site : s.out.length === 0), `${name}'s page does not offer a demo, a sign-in or a purchase${site ? ", and links to " + site : ""}`);
  if (site) await page.screenshot({ path: `${OUT}www-solution-${id}.png` });
  const html = await (await page.request.get(`${BASE}/solutions/${id}`)).text();
  check(html.includes(`<h1>${name}</h1>`) && html.includes("<b>Coming Soon.</b>") && (html.match(/<h1[ >]/g) || []).length === 1, `${name}'s page is sent ready to read, with one heading and the Coming Soon line`);
}
// What the server sends for crawlers: the readable page and its structured data (the site's data for the browser app sits between them).
const sentParts = (html) => ({ page: html.slice(html.indexOf('<div class="page ssr">')).split("</main>")[0], ld: (html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s) || ["", ""])[1] });
const liveHtml = (await (await page.request.get(BASE + "/solutions/nexapair")).text());
check(!/Coming Soon/i.test(sentParts(liveHtml).page) && liveHtml.includes('href="https://www.nexapair.com/"') && !/nexapair\.in\b/.test(liveHtml) && liveHtml.includes('href="https://www.nexapair.ae/"'), "NexaPair's page is sent with both links and without the tag");
const sm = await (await page.request.get(BASE + "/sitemap.xml")).text();
check(SIX.every((id) => sm.includes(`/solutions/${id}</loc>`)), "the sitemap has all six solution pages");
const llms = await (await page.request.get(BASE + "/llms.txt")).text();
check(SIX.every((id) => llms.includes(`/solutions/${id})`)) && (llms.match(/\(Coming Soon\)/g) || []).length === 4 && llms.includes("India: https://www.nexapair.com") && llms.includes("UAE and other GCC countries: https://www.nexapair.ae"), "the summary for AI assistants lists the six, marks four as coming soon and gives NexaPair's India address");
// Due Diligence & Background Screening Services: a service in Crisis & Resilience, described overall and by kind of engagement.
// The owner asked that the page does not itemise the checks performed or the sources examined; NOLIST guards that.
const DD = "/services/crisis-resilience/due-diligence-background-screening-services";
const KINDS = ["Senior Management Due Diligence", "Ethics & Integrity Due Diligence", "Pre-acquisition Due Diligence", "Investigative Due Diligence", "Background Screening", "Third-party and Vendor Due Diligence", "International Due Diligence"];
const NOLIST = /background verification|basic due diligence|enhanced[- ]plus|enhanced due diligence|common-directorship|director network|beneficial owner|litigation|sanctions|watch-?list|adverse[- ]media|asset tracing|pre-employment|registr(y|ies)|court records/i;
const PROMISE = /\b(within \d+|\d+ (hours|days|countries|jurisdictions)|guarantee|certified|ISO ?\d|₹|100%)/i;
await page.goto(BASE + DD);
await page.waitForSelector("#engagements .svc-card");
const ddp = await page.evaluate(() => ({ h1: [...document.querySelectorAll("h1")].map((h) => h.textContent), cards: [...document.querySelectorAll("#engagements .svc-card")].map((c) => ({ name: c.querySelector("h3").textContent, text: c.querySelector("p").textContent, link: c.querySelector("a")?.getAttribute("href") || "" })),
  text: [...document.querySelectorAll("#main section")].filter((x) => !x.querySelector(".svc-related")).map((x) => x.textContent).join(" "), menu: !!document.querySelector(`.mega a[href="${location.pathname}"]`) }));
check(ddp.h1.length === 1 && ddp.h1[0] === "Due Diligence & Background Screening Services", "the due diligence and background screening service has its own page with one main heading");
check(ddp.cards.map((x) => x.name).join("|") === KINDS.join("|") && ddp.cards.every((x) => /^For /.test(x.text) && /You receive/.test(x.text)), `its page presents the kinds of engagement, each saying when it is needed and what the client receives (${ddp.cards.length})`);
check(ddp.cards[5].link === "/solutions/nexapair" && ddp.cards[2].link === "/services/strategy-deals/commercial-financial-and-integrity-due-diligence" && ddp.cards[6].link === "/services/international-desk/international-due-diligence-and-background-checks", "third-party due diligence points to NexaPair, and the pre-acquisition and international kinds to their own service pages");
check(!NOLIST.test(ddp.text), `the page does not itemise the checks performed or the sources examined${NOLIST.test(ddp.text) ? " (found: " + ddp.text.match(NOLIST)[0] + ")" : ""}`);
check(/lawful public sources/.test(ddp.text) && /No review can be exhaustive/.test(ddp.text) && !PROMISE.test(ddp.text), "the page says what the work relies on and makes no promise of time, price, coverage or certification");
check(ddp.menu, "the Services menu links to it");
await page.screenshot({ path: OUT + "www-due-diligence.png", fullPage: true });
await page.goto(BASE + "/services/crisis-resilience");
await page.waitForSelector(".phero h1");
check(!!(await page.$(`#main a[href="${DD}"]`)), "the Crisis & Resilience page lists it");
const ddHtml = await (await page.request.get(BASE + DD)).text();
const ddSent = sentParts(ddHtml);
check(ddSent.page.includes("<h1>Due Diligence &amp; Background Screening Services</h1>") && KINDS.every((n) => ddSent.page.includes(`<b>${n.replace("&", "&amp;")}</b>`) && ddSent.ld.includes(JSON.stringify(n))) && ddSent.ld.includes('"hasOfferCatalog"') && ddSent.page.includes('<a href="/solutions/nexapair">'), "the page is sent ready to read, with the kinds of engagement, the NexaPair link and structured data");
check(ddSent.page.length > 500 && !NOLIST.test(ddSent.page) && !NOLIST.test(ddSent.ld.slice(ddSent.ld.indexOf('"hasOfferCatalog"'))), "what is sent to search engines, and its structured data, carry no itemised checklist either");
check(sm.includes(`${DD}</loc>`) && llms.includes(`${DD})`), "the sitemap and the summary for AI assistants include it");
// What Kay knows is built from the same data (apps/www/src/kay.ts); bundle it and read it.
{
  const { buildSync } = createRequire(import.meta.url)("esbuild");
  const out = join(tmpdir(), `kay-knowledge-${process.pid}.mjs`);
  buildSync({ entryPoints: [new URL("../../apps/www/src/kay.ts", import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  const { kayKnowledge } = await import(out);
  const K = kayKnowledge(JSON.parse(readFileSync(new URL("../../apps/www/src/site-data.json", import.meta.url), "utf8")));
  rmSync(out, { force: true });
  const lines = Object.fromEntries(SIX.map((id) => [id, K.split("\n").find((l) => l.includes(`[/solutions/${id}]`)) || ""]));
  check(SIX.every((id) => lines[id]) && SIX.every((id) => lines[id].includes("COMING SOON") === SOON.includes(id)), "Kay knows the six solutions and which four are coming soon");
  const dd = K.split("\n").find((l) => l.includes(DD)) || "";
  check(KINDS.every((n) => dd.includes(n)) && dd.includes("lawful public sources") && !NOLIST.test(dd.replace("do not list the individual checks or sources", "")), "Kay knows the due diligence and background screening service by its kinds of engagement, without a checklist");
  check(lines.nexapair.includes("www.nexapair.com (India)") && lines.nexapair.includes("www.nexapair.ae (UAE and other GCC countries)") && !/nexapair\.in\b|coming soon/i.test(lines.nexapair) && lines.meet.includes("meet.kayaksa.com") && lines.graphiq.includes("graphiq.kayaksa.com"), "Kay knows NexaPair's two sites and where to read about Meet by Kayak and GraphIQ");
}
// phone
const sp = await browser.newPage({ viewport: { width: 400, height: 860 } });
for (const path of ["/solutions", "/solutions/nexapair", "/solutions/graphiq"]) {
  await sp.goto(BASE + path); await sp.waitForSelector(".phero h1"); await sp.waitForTimeout(600);
  check(!(await sp.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), `${path} fits a phone without sideways scroll`);
  await sp.screenshot({ path: `${OUT}www-phone${path.replaceAll("/", "-")}.png`, fullPage: true });
}
await sp.close();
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
