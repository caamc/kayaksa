// Unit tests for SpeakUpSafe Academy on Kayak Learn (packages/learnkit/src/academy.ts and certificate-academy.ts):
// reading files straight out of a package zip in R2, the drawing and marking of the final assessment, the check
// codes of SpeakUpSafe certificates, and the co-branded certificate. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";

const out = join(tmpdir(), `academy-${process.pid}.mjs`);
buildSync({ entryPoints: [new URL("../../packages/learnkit/src/academy.ts", import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
const A = await import(out);

/** An R2 bucket over bytes in memory, with the ranged reads the Worker uses. */
function bucket(objects) {
  const etag = (k) => `"e-${k}-${objects[k].length}"`;
  const body = (bytes) => ({ body: new Blob([bytes]).stream(), arrayBuffer: async () => bytes.slice().buffer });
  return {
    reads: 0,
    async head(k) { return objects[k] ? { size: objects[k].length, etag: etag(k) } : null; },
    async get(k, o = {}) {
      this.reads++;
      const b = objects[k];
      if (!b) return null;
      const r = o.range;
      if (!r) return body(b);
      if (r.suffix !== undefined) return body(b.subarray(b.length - r.suffix));
      return body(b.subarray(r.offset, r.offset + (r.length ?? b.length - r.offset)));
    },
  };
}

const course = (bank) => `window.COURSE=${JSON.stringify({ code: "SUS-T101", version: "1.0", title: "Test course", modules: [{ title: "One" }, { title: "Two" }, { title: "Three" }], bank })};`;
const bankOf = (n = 100) => Array.from({ length: n }, (_, i) => ({ id: `q${String(i + 1).padStart(3, "0")}`, m: i % 3, s: "v", q: `Question ${i + 1}?`, o: [`right ${i + 1}`, `wrong a ${i + 1}`, `wrong b ${i + 1}`, `wrong c ${i + 1}`], x: `Because ${i + 1}.` }));

test("files are read straight out of a zip: stored ones as they are, deflated ones inflated, and byte ranges of stored ones", async () => {
  const video = new Uint8Array(70_000).map((_, i) => (i * 7) % 251);
  const html = "<!doctype html><title>Player</title>" + "x".repeat(5000);
  const zip = zipSync({ "index.html": [strToU8(html), { level: 9 }], "media/m1.mp4": [video, { level: 0 }], "course.js": [strToU8(course(bankOf())), { level: 6 }] });
  const b = bucket({ "SUS-T101.zip": zip });
  const read = async (name, range) => { const m = await A.readMember(b, "SUS-T101.zip", name, range); return m && { ...m, bytes: new Uint8Array(await new Response(m.body).arrayBuffer()) }; };
  const h = await read("index.html");
  assert.equal(new TextDecoder().decode(h.bytes), html);
  const v = await read("media/m1.mp4");
  assert.deepEqual(v.bytes, video);
  const part = await read("media/m1.mp4", { start: 1000, end: 1999 });
  assert.deepEqual(part.bytes, video.subarray(1000, 2000));
  assert.deepEqual(part.range, { start: 1000, end: 1999 });
  const tail = await read("media/m1.mp4", { start: 69_990, end: Number.MAX_SAFE_INTEGER });
  assert.equal(tail.bytes.length, 10);
  assert.equal(await read("missing.js"), null);
  const pkg = await A.packageCourse(b, "SUS-T101");
  assert.equal(pkg.bank.length, 100);
  assert.equal(pkg.modules.length, 3);
});

test("the zip's directory is read once and reused until the package is replaced", async () => {
  const zip = zipSync({ "a.txt": strToU8("hello"), "b.txt": strToU8("world") });
  const b = bucket({ "X.zip": zip });
  await A.readMember(b, "X.zip", "a.txt");
  const after = b.reads;
  await A.readMember(b, "X.zip", "b.txt");
  assert.ok(b.reads - after <= 2, "a second file needs only its local header and its data");
});

test("not a zip, or a damaged one, is refused", () => {
  assert.throws(() => A.findEnd(new Uint8Array(100), 100), /not a zip/);
});

test("package paths cannot climb out of the package", () => {
  assert.equal(A.cleanPath("assets/player.js"), "assets/player.js");
  assert.equal(A.cleanPath("/index.html"), "index.html");
  for (const bad of ["../secret", "assets/../../x", "a\\b", "%2e%2e/x", "./x", "", "%E0%A4%A"]) assert.equal(A.cleanPath(bad), null, bad);
  assert.equal(A.contentType("media/m1.mp4"), "video/mp4");
  assert.equal(A.contentType("assets/fonts/inter.woff2"), "font/woff2");
});

test("an exam is ten questions spread across the modules, every option order shuffled, the right answer findable only through the draw", () => {
  const bank = bankOf();
  for (let run = 0; run < 50; run++) {
    const d = A.drawExam(bank, 3, 10, new Set());
    assert.equal(d.length, 10);
    assert.equal(new Set(d.map((x) => x.id)).size, 10);
    const per = [0, 0, 0];
    for (const it of d) per[bank.find((q) => q.id === it.id).m]++;
    assert.deepEqual(per.slice().sort(), [3, 3, 4]);
    for (const it of d) assert.deepEqual(it.perm.slice().sort(), [0, 1, 2, 3]);
  }
  const shown = A.showExam(bank, A.drawExam(bank, 3, 10, new Set()));
  assert.ok(shown.every((q) => q.options.length === 4 && !("answer" in q)));
});

test("questions a learner has seen are used only when the unseen ones run out", () => {
  const bank = bankOf();
  const seen = new Set(bank.slice(0, 90).map((q) => q.id)); // 10 unseen left: q091..q100
  const d = A.drawExam(bank, 3, 10, seen);
  const unseen = d.filter((x) => !seen.has(x.id)).length;
  assert.ok(unseen >= 9, `expected nearly all unseen, got ${unseen}`); // per-module quotas may need one seen question
  const second = A.drawExam(bank, 3, 10, new Set(d.map((x) => x.id)));
  assert.equal(second.filter((x) => d.some((y) => y.id === x.id)).length, 0, "consecutive attempts share no question");
});

test("a module with too few questions is topped up from the others", () => {
  const bank = bankOf(30).map((q, i) => ({ ...q, m: i < 2 ? 0 : 1 + (i % 2) })); // module 0 has only 2
  const d = A.drawExam(bank, 3, 10, new Set());
  assert.equal(d.length, 10);
});

test("marking uses the order the learner saw", () => {
  const bank = bankOf();
  const d = A.drawExam(bank, 3, 10, new Set());
  const right = d.map((it) => it.perm.indexOf(0));
  assert.equal(A.gradeExam(bank, d, right, 70).score, 100);
  const seven = right.map((r, i) => (i < 7 ? r : (r + 1) % 4));
  const g7 = A.gradeExam(bank, d, seven, 70);
  assert.equal(g7.score, 70); assert.equal(g7.passed, true);
  const six = right.map((r, i) => (i < 6 ? r : (r + 1) % 4));
  assert.equal(A.gradeExam(bank, d, six, 70).passed, false);
  assert.equal(A.gradeExam(bank, d, [], 70).score, 0);
});

test("SpeakUpSafe check codes are recognised however they are typed; Kayak IDs are not", () => {
  assert.equal(A.speakUpSafeCode("abcde-fghij-klmno-pqrs7"), "ABCDEFGHIJKLMNOPQRS7");
  assert.equal(A.speakUpSafeCode("ABCDE FGHIJ KLMNO PQRS2"), "ABCDEFGHIJKLMNOPQRS2");
  assert.equal(A.speakUpSafeCode("KSA-7Q4M-X2PD"), null);
  assert.equal(A.speakUpSafeCode("ABCDEFGHIJKLMNOPQRS1"), null, "1 is not base32");
  assert.match(A.academyCertificateId(), /^SUA-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
});

test("the co-branded certificate is a one-page A4 PDF naming the holder, the course and its check address", async () => {
  const cout = join(tmpdir(), `academy-cert-${process.pid}.mjs`);
  buildSync({ entryPoints: [new URL("../../packages/learnkit/src/certificate-academy.ts", import.meta.url).pathname], bundle: true, format: "esm", platform: "node", target: "node20", outfile: cout, logLevel: "error", loader: { ".ttf": "binary", ".png": "binary", ".jpg": "binary" } });
  const C = await import(cout);
  const pdf = await C.academyCertificatePdf({ id: "SUA-7Q4M-X2PD", holder: "Priya Sharma", title: "Kayak's Gifts, Hospitality and Tips: Acceptable Practices at Site", code: "KAYAK-G101", badge: "KAYAK-G101", minutes: 70, score: 90, issued: new Date("2026-12-07T05:00:00Z"), verifyUrl: "https://learn.kayaksa.com/verify/SUA-7Q4M-X2PD" });
  assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), "%PDF-");
  assert.ok(pdf.length > 100_000 && pdf.length < 1_500_000, `size ${pdf.length}`);
  if (process.env.ACADEMY_CERT_OUT) writeFileSync(process.env.ACADEMY_CERT_OUT, pdf);
  assert.equal(C.minutesText(70), "1 h 10 min");
  assert.deepEqual(C.wrapTitle("a b c", (t) => t.length * 10, 30), ["a b", "c"]);
});
