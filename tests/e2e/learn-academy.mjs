// End-to-end check of SpeakUpSafe Academy on learn.kayaksa.com, against `wrangler dev` with local D1 and R2.
//
//   npm run build && python3 packages/learnkit/content/build.py
//   npx wrangler d1 migrations apply kayaksa-learn --local -c apps/learn/wrangler.local.jsonc --persist-to <state>
//   npx wrangler r2 object put kayaksa-learn-academy/SUS-L101.zip --file <the course zip> --local -c ... --persist-to <state>
//   npx wrangler dev -c apps/learn/wrangler.local.jsonc --port 8703 --persist-to <state> --var SITE_URL:http://127.0.0.1:8703
//   STATE=<state> ZIP=<the course zip> node tests/e2e/learn-academy.mjs
//
// (wrangler.local.jsonc is apps/learn/wrangler.jsonc without the production route.) The learner is enrolled by a
// row written straight into the local database, as a paid order would. Module timings are back-dated in the
// local database instead of waiting for the videos.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://127.0.0.1:8703";
const STATE = process.env.STATE || "/tmp/kl-state";
const ZIP = process.env.ZIP;
const CFG = new URL("../../apps/learn/wrangler.local.jsonc", import.meta.url).pathname;
const OUT = new URL("./out/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const ID = "sus-speak-up-culture", CODE = "SUS-L101";
const fails = [];
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) fails.push(msg); };
const sql = (q) => JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "kayaksa-learn", "--local", "-c", CFG, "--persist-to", STATE, "--json", "--command", q], { encoding: "utf8", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } }))[0].results;

const bank = JSON.parse(strFromU8(unzipSync(new Uint8Array(readFileSync(ZIP)), { filter: (f) => f.name === "course.js" })["course.js"]).replace(/^window\.COURSE=/, "").replace(/;\s*$/, "")).bank;
const rightIndex = (q) => { const b = bank.find((x) => x.q === q.q); return q.options.indexOf(b.o[0]); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
const H = { Origin: BASE, "Content-Type": "application/json" };
const post = (p, data) => page.request.post(BASE + p, { headers: H, data });

// Signed out: the package is not served.
check((await page.request.get(`${BASE}/academy/${CODE}/index.html`)).status() === 401, "signed out, the course player is refused");

const email = `academy${Date.now()}@example.com`;
check((await post("/api/auth/signup", { name: "Priya Sharma", email, password: "Correct horse battery 42", consent: true })).ok(), "a learner signs up");
check((await page.request.get(`${BASE}/academy/${CODE}/index.html`)).status() === 402, "signed in but not enrolled, the course player is refused");
check((await page.request.get(`${BASE}/api/learn/courses/${ID}/academy`)).status() === 402, "and so is the course's player data");

const uid = sql(`SELECT id FROM users WHERE email = '${email}'`)[0].id;
sql(`INSERT INTO enrolments (user_id, course_id, granted_by, created_at, expires_at) VALUES ('${uid}', '${ID}', 'e2e', '2026-12-07T00:00:00Z', '2027-12-07T00:00:00Z')`);

// Files out of the zip in R2.
const idx = await page.request.get(`${BASE}/academy/${CODE}/index.html`);
check(idx.ok() && (await idx.text()).includes("course.js"), "enrolled, the player's page is served from the zip");
check(/frame-ancestors 'self'/.test(idx.headers()["content-security-policy"] || "") && idx.headers()["x-frame-options"] === "SAMEORIGIN", "the player may be framed only by this site");
const part = await page.request.get(`${BASE}/academy/${CODE}/media/m1.mp4`, { headers: { Range: "bytes=0-1023" } });
check(part.status() === 206 && (await part.body()).length === 1024 && /^bytes 0-1023\//.test(part.headers()["content-range"]), "a video byte range is served (206)");
const js = await page.request.get(`${BASE}/academy/${CODE}/assets/player.js`);
check(js.ok() && (await js.text()).includes("kayakLearn"), "a deflated file is inflated on the way out");
check((await page.request.get(`${BASE}/academy/NOPE-1/index.html`)).status() === 404, "an unknown course code is not found");

// The course page and the player.
await page.goto(`${BASE}/#/course/${ID}`);
await page.waitForSelector("h1");
const head = await page.textContent("main");
check(head.includes("SpeakUpSafe Academy with Kayak Learn") && head.includes(CODE), "the course page is co-branded and names the course code");
check(await page.isVisible(`img[src="/academy-badges/${CODE}.png"]`), "the course page shows the course's badge");
await page.screenshot({ path: OUT + "academy-course.png" });
await page.click(`a[href="#/course/${ID}/play"]`);
const frameEl = await page.waitForSelector("iframe.ac-frame");
const frame = await frameEl.contentFrame();
await frame.waitForSelector("#start", { timeout: 20000 });
check(!(await frame.$(".preview")), "the player finds Kayak Learn's SCORM connection (no preview banner)");
check((await frame.evaluate(() => !!(window.parent.API && window.parent.API.kayakLearn))), "the player sees Kayak Learn's extension");
await page.screenshot({ path: OUT + "academy-player.png" });
await frame.click("#start");
await frame.waitForSelector("#vid", { timeout: 15000 });
await page.waitForTimeout(1500);
check(sql(`SELECT COUNT(*) n FROM academy_opens WHERE user_id = '${uid}' AND lesson_id = 'm1'`)[0].n === 1, "opening module 1's video is recorded");
await page.screenshot({ path: OUT + "academy-video.png" });

const early = await post("/api/learn/progress", { courseId: ID, lessonId: "m1" });
check(early.status() === 409, "a module cannot be finished sooner than its video runs");
const noOpen = await post("/api/learn/progress", { courseId: ID, lessonId: "m3" });
check(noOpen.status() === 409, "a module that was never opened cannot be finished");

// Leaving the player saves where the learner is.
await page.goto(`${BASE}/#/course/${ID}`);
await page.waitForTimeout(1500);
const saved = await (await page.request.get(`${BASE}/api/learn/courses/${ID}/academy`)).json();
check(saved.state.data.length > 50 && JSON.parse(saved.state.data).cur === "0:v", "the player's progress is saved on the server when the learner leaves");

// The exam is closed until every module is finished.
check((await post(`/api/learn/courses/${ID}/exam/start`, {})).status() === 409, "the final assessment stays closed until every module is finished");
for (const m of ["m1", "m2", "m3"]) sql(`INSERT OR REPLACE INTO academy_opens (user_id, course_id, lesson_id, opened_at) VALUES ('${uid}', '${ID}', '${m}', '2026-12-06T00:00:00Z')`);
for (const m of ["m1", "m2", "m3"]) check((await post("/api/learn/progress", { courseId: ID, lessonId: m })).ok(), `module ${m} finished after its time`);

// Attempt 1: fail. Attempt 2: new questions, pass.
const a1 = await (await post(`/api/learn/courses/${ID}/exam/start`, {})).json();
check(a1.questions?.length === 10 && a1.attempt === 1, "attempt 1 draws ten questions");
check(a1.questions.every((q) => !("answer" in q)), "no answers are sent with the questions");
const again = await (await post(`/api/learn/courses/${ID}/exam/start`, {})).json();
check(again.drawId === a1.drawId, "starting again before submitting resumes the same attempt");
const r1 = await (await post(`/api/learn/courses/${ID}/quiz`, { drawId: a1.drawId, answers: a1.questions.map((q) => (rightIndex(q) + 1) % q.options.length) })).json();
check(r1.passed === false && r1.score === 0 && r1.attempt === 1, "all wrong: 0%, not passed");
check(r1.review.every((x) => !("answer" in x)), "the result says right or wrong, never which option was right");
check((await post(`/api/learn/courses/${ID}/quiz`, { drawId: a1.drawId, answers: [] })).status() === 409, "an attempt cannot be submitted twice");
const a2 = await (await post(`/api/learn/courses/${ID}/exam/start`, {})).json();
check(a2.attempt === 2 && a2.drawId !== a1.drawId, "attempt 2 is a new draw");
check(!a2.questions.some((q) => a1.questions.some((p) => p.q === q.q)), "attempt 2 shares no question with attempt 1");
const answers = a2.questions.map(rightIndex);
answers[9] = (answers[9] + 1) % 4; // 90%
const r2 = await (await post(`/api/learn/courses/${ID}/quiz`, { drawId: a2.drawId, answers })).json();
check(r2.passed === true && r2.score === 90, "nine right: 90%, passed");
const cert = r2.issued?.find((x) => x.kind === "course");
check(!!cert && /^SUA-/.test(cert.id), `a SpeakUpSafe Academy certificate is issued (${cert?.id})`);
check((await post(`/api/learn/courses/${ID}/exam/start`, {})).status() === 409, "a passed assessment cannot be taken again");

const pdf = await page.request.get(`${BASE}/api/learn/certificates/${cert.id}/pdf`);
const pdfBytes = await pdf.body();
check(pdf.ok() && pdfBytes.subarray(0, 5).toString() === "%PDF-" && /SpeakUpSafe-Academy-Certificate/.test(pdf.headers()["content-disposition"]), "the certificate downloads as a PDF");
writeFileSync(OUT + "academy-certificate.pdf", pdfBytes);

const v = await page.request.get(`${BASE}/verify/${cert.id}`);
const vt = await v.text();
check(v.ok() && vt.includes("Priya Sharma") && vt.includes("SpeakUpSafe Academy with Kayak Learn") && vt.includes("90%") && vt.includes("Anuj Matushankar Choudhary"), "the certificate's QR page confirms it, co-branded, with the score and signatory");
await page.goto(`${BASE}/verify/${cert.id}`);
await page.screenshot({ path: OUT + "academy-verify.png", fullPage: true });
const sus = await page.request.get(`${BASE}/verify/ABCDE-FGHIJ-KLMNO-PQRS7?env=test`);
check(sus.ok() && /SpeakUpSafe/.test(await sus.text()), "a SpeakUpSafe SafeLearn check code is answered (from SpeakUpSafe's check)");

// The assessment page in the browser.
await page.goto(`${BASE}/#/course/${ID}/quiz`);
await page.waitForSelector(".note.ok");
check((await page.textContent(".note.ok")).includes("You passed with 90%"), "the assessment page shows the pass and the certificate");
await page.screenshot({ path: OUT + "academy-exam-passed.png" });

// Last, because Kayak Shield blocks the address that sends it: a path that climbs out of the package.
check((await page.request.get(`${BASE}/academy/${CODE}/..%2f..%2fwrangler.jsonc`)).status() >= 400, "a path that climbs out of the package is refused");
check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" | ") : ""}`);
await browser.close();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
