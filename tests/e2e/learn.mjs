// End-to-end check of learn.kayaksa.com against `wrangler dev` (default http://127.0.0.1:8703).
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import { readFileSync, mkdirSync } from "node:fs";

const BASE = process.env.BASE || "http://127.0.0.1:8703";
const OUT = new URL("./out/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const CAT = JSON.parse(readFileSync(new URL("../../packages/learnkit/content/catalog.json", import.meta.url), "utf8"));
const fails = [];
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) fails.push(msg); };

const browser = await chromium.launch();
// Kayak Shield refuses "HeadlessChrome", so present as a normal browser.
const _nc = browser.newContext.bind(browser); browser.newContext = (o = {}) => _nc({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36", ...o });
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error" && !/favicon|401|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });

await page.goto(BASE + "/");
await page.waitForSelector(".course-card");
const cards = await page.$$eval(".course-card", (x) => x.length);
check(cards >= 20, `home lists paths and courses (${cards} cards)`);
const internalShown = await page.$$eval(".course-card", (x) => x.some((e) => e.textContent.includes("Kayak staff")));
check(!internalShown, "staff-only courses are hidden on the public site");
await page.screenshot({ path: OUT + "learn-home.png", fullPage: true });

const r404 = await page.request.get(`${BASE}/api/learn/courses/kayak-who-we-are/lessons/l1`);
check(r404.status() === 404, "internal lesson content is not served publicly");

// Sign up
const email = `learner${Date.now()}@example.com`;
await page.click("[data-auth=up]");
await page.fill("#name", "Meera Iyer");
await page.fill("#email", email);
await page.fill("#password", "Correct horse battery 42");
await page.click("[data-a=go]");
await page.waitForSelector("#ae:not([hidden])", { timeout: 4000 }).catch(() => {});
check(await page.isVisible("#ae"), "sign-up refuses without privacy consent");
await page.check("#consent");
await page.click("[data-a=go]");
await page.waitForSelector("a[href='#/certificates']", { timeout: 10000 });
check(true, "sign-up works and signs the learner in");

// Paid access: lessons are locked until enrolment
const locked = await page.request.get(`${BASE}/api/learn/courses/posh/lessons/l1`);
check(locked.status() === 402, "lessons are locked until the learner enrols");
await page.goto(`${BASE}/#/course/posh`);
await page.waitForSelector("[data-enrol]");
const priceText = await page.textContent(".buy");
check(priceText.includes("₹15,000") && priceText.includes("₹10,000") && priceText.includes("33% off"), "course shows list ₹15,000, offer ₹10,000, 33% off");
await page.screenshot({ path: OUT + "learn-course-buy.png" });
await page.click("[data-enrol]");
await page.waitForSelector("#bs");
check((await page.textContent("#sum")).includes("₹11,800"), "checkout shows ₹11,800 with GST for Maharashtra");
await page.selectOption("#bs", "Karnataka");
check((await page.textContent("#sum")).includes("IGST"), "out-of-state buyers are charged IGST");
await page.screenshot({ path: OUT + "learn-checkout.png" });
await page.click("[data-a=go]");
await page.waitForSelector("#ee:not([hidden])");
check((await page.textContent("#ee")).includes("terms"), "checkout needs the terms accepted");
await page.check("#bt");
await page.click("[data-a=go]");
await page.waitForFunction(() => location.hash === "#/purchases", null, { timeout: 10000 });
await page.waitForSelector("text=Awaiting payment");
check(true, "without the payment gateway, the order waits for a payment link");
// Record the payment as the team would from the internal portal
const { execSync } = await import("node:child_process");
const ord = (await (await page.request.get(`${BASE}/api/pay/orders`)).json()).orders[0].id;
const now = new Date().toISOString(), until = new Date(Date.now() + 365 * 864e5).toISOString();
execSync(`npx wrangler d1 execute kayaksa-learn --local --command "UPDATE orders SET status='paid', method='bank', invoice_no='KL/26-27/00001', paid_at='${now}' WHERE id='${ord}'; INSERT INTO enrolments (user_id, course_id, order_id, created_at, expires_at) SELECT user_id, 'posh', id, '${now}', '${until}' FROM orders WHERE id='${ord}';"`, { cwd: new URL("../../apps/learn/", import.meta.url).pathname, stdio: "ignore" });
const inv = await page.request.get(`${BASE}/invoice/${ord}`);
check(inv.ok() && (await inv.text()).includes("KL/26-27/00001"), "invoice page shows the invoice number");

// Complete a course
const c = CAT.courses.find((x) => x.id === "posh");
await page.goto(`${BASE}/#/course/posh`);
await page.waitForSelector("h1");
await page.screenshot({ path: OUT + "learn-course.png" });
for (const l of c.lessons) {
  await page.goto(`${BASE}/#/course/posh/lesson/${l.id}`);
  await page.waitForSelector("#done");
  if (l.id === "l1") await page.screenshot({ path: OUT + "learn-lesson.png", fullPage: true });
  await page.click("#done");
  await page.waitForTimeout(400);
}
await page.waitForSelector("#qf");
// first a failing attempt
for (let i = 0; i < c.quiz.questions.length; i++) {
  const wrong = (c.quiz.questions[i].answer + 1) % c.quiz.questions[i].options.length;
  await page.check(`input[name=q${i}][value="${wrong}"]`);
}
await page.click("#qf button[type=submit]");
await page.waitForSelector("#res .note");
check((await page.textContent("#res")).includes("Not this time"), "failing the assessment gives no certificate");
// Leave the marked form before opening a fresh one: the page redraws after a fetch, so without this wait the answers
// below can be ticked on the old form and wiped by the redraw, and the empty new form then refuses to submit.
await page.goto(`${BASE}/#/course/posh`); await page.waitForSelector("#qf", { state: "detached" }); await page.goto(`${BASE}/#/course/posh/quiz`);
await page.waitForSelector("#qf");
for (let i = 0; i < c.quiz.questions.length; i++) await page.check(`input[name=q${i}][value="${c.quiz.questions[i].answer}"]`);
await page.click("#qf button[type=submit]");
await page.waitForSelector("#res .note");
const res = await page.textContent("#res");
check(res.includes("You passed") && res.includes("certificate"), "passing issues a certificate");
await page.screenshot({ path: OUT + "learn-quiz.png", fullPage: true });
const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#res a.btn")]);
const pdfPath = OUT + "learn-certificate.pdf";
await dl.saveAs(pdfPath);
check(readFileSync(pdfPath).subarray(0, 4).toString() === "%PDF", "certificate downloads as a PDF");

const me = await (await page.request.get(`${BASE}/api/learn/me`)).json();
const certId = me.certificates[0]?.id;
check(/^KSA-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(certId || ""), `certificate ID issued (${certId})`);
await page.goto(`${BASE}/verify/${certId}`);
check((await page.textContent("body")).includes("Meera Iyer"), "public verify page confirms the holder");
await page.screenshot({ path: OUT + "learn-verify.png" });
await page.goto(`${BASE}/verify/KSA-0000-0000`);
check((await page.textContent("body")).includes("No certificate"), "unknown ID is reported as not found");

// Byte check (unlocked by the enrolment)
await page.goto(`${BASE}/#/byte/byte-deepfake`);
await page.waitForSelector("[data-o]");
await page.click("[data-o='1']");
await page.waitForSelector("#why:not([hidden])");
check((await page.textContent("#why")).includes("Correct"), "awareness byte check works");

// Export and delete
const exp = await page.request.get(`${BASE}/api/account/export`);
check(exp.ok() && (await exp.json()).certificates.length === 1, "learner can download their data");
await page.goto(`${BASE}/#/account`);
await page.waitForSelector("#del");
await page.screenshot({ path: OUT + "learn-account.png" });
await page.click("#del");
await page.fill("#dp", "Correct horse battery 42");
await page.click("[data-a=yes]");
await page.waitForSelector("[data-auth=up]", { timeout: 10000 });
const gone = await page.request.get(`${BASE}/api/learn/verify/${certId}`);
check(gone.status() === 404, "deleting the account erases the certificate");

// Mobile
const m = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
await m.goto(BASE + "/");
await m.waitForSelector(".course-card");
const overflow = await m.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
check(!overflow, "no sideways scroll on a phone");
await m.screenshot({ path: OUT + "learn-mobile.png" });

check(errors.length === 0, `no browser errors${errors.length ? ": " + errors.slice(0, 5).join(" | ") : ""}`);
await browser.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nAll learn checks passed");
