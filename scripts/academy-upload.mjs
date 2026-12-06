// Puts SpeakUpSafe Academy course packages into Kayak Learn's private bucket, one "<CODE>.zip" per course.
//
//   node scripts/academy-upload.mjs <folder or zip> [...more]          check, then upload to Cloudflare (needs `wrangler login`
//                                                                      or CLOUDFLARE_API_TOKEN with R2 edit)
//   node scripts/academy-upload.mjs --check <folder or zip>            check only, upload nothing
//   node scripts/academy-upload.mjs --local --persist-to <dir> <zips>   into a local `wrangler dev` bucket instead
//
// Each zip is checked before it is sent: it must be a SCORM 1.2 package with imsmanifest.xml at its root, its
// course.js must name a course code that Kayak Learn's catalogue knows, carry a 100-question bank and the same
// number of modules as the catalogue, and every video the course plays must be in the zip, stored uncompressed
// (so it can be streamed straight out of the zip). A package that is replaced takes effect within a minute.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { unzipSync, strFromU8 } from "fflate";

const BUCKET = "kayaksa-learn-academy";
const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const local = args.includes("--local");
const persist = args.includes("--persist-to") ? args[args.indexOf("--persist-to") + 1] : null;
const paths = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--persist-to");
if (!paths.length) { console.error("Give the folder that holds the course zips, or the zips themselves."); process.exit(2); }

const catalog = JSON.parse(readFileSync(new URL("../packages/learnkit/content/catalog.json", import.meta.url), "utf8"));
const byCode = new Map(catalog.courses.filter((c) => c.academy).map((c) => [c.academy.code, c]));
const zips = paths.flatMap((p) => (statSync(p).isDirectory() ? readdirSync(p).filter((f) => f.toLowerCase().endsWith(".zip")).map((f) => join(p, f)) : [p]));

/** The file names and compression of a zip, from its central directory. */
function directory(buf) {
  let i = buf.length - 22;
  while (i >= 0 && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < 0) throw new Error("not a zip file");
  const n = buf.readUInt16LE(i + 10), off = buf.readUInt32LE(i + 16);
  const out = new Map();
  for (let p = off, k = 0; k < n; k++) {
    const method = buf.readUInt16LE(p + 10), nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32);
    out.set(buf.toString("utf8", p + 46, p + 46 + nameLen), method);
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

let bad = 0;
const ready = [];
for (const z of zips) {
  const problems = [];
  let code = "?";
  try {
    const buf = readFileSync(z);
    const dir = directory(buf);
    if (!dir.has("imsmanifest.xml")) problems.push("imsmanifest.xml is not at the root of the zip");
    const files = unzipSync(new Uint8Array(buf), { filter: (f) => f.name === "course.js" || f.name === "imsmanifest.xml" });
    if (files["imsmanifest.xml"] && !/ADL SCORM|adlcp_rootv1p2|schemaversion>\s*1\.2/i.test(strFromU8(files["imsmanifest.xml"]))) problems.push("the manifest is not SCORM 1.2");
    if (!files["course.js"]) throw new Error("course.js is missing");
    const C = JSON.parse(strFromU8(files["course.js"]).replace(/^\s*window\.COURSE\s*=\s*/, "").replace(/;\s*$/, ""));
    code = C.code;
    const entry = byCode.get(code);
    if (!entry) problems.push(`course code ${code} is not in Kayak Learn's catalogue (packages/learnkit/content/catalog_academy.py)`);
    if (!Array.isArray(C.bank) || C.bank.length !== 100) problems.push(`the question bank has ${C.bank?.length ?? 0} questions, not 100`);
    if (new Set(C.bank.map((q) => q.id)).size !== C.bank.length) problems.push("question ids repeat");
    if (entry && entry.lessons.length !== C.modules.length) problems.push(`${C.modules.length} modules in the package, ${entry.lessons.length} in the catalogue`);
    for (const [i, m] of C.modules.entries()) {
      const src = String(m.video?.src || "");
      if (!dir.has(src)) problems.push(`module ${i + 1}'s video ${src} is not in the zip`);
      else if (dir.get(src) !== 0) problems.push(`${src} is compressed; videos must be stored uncompressed`);
    }
    if (entry && C.version !== entry.academy.version) console.log(`  note: ${code} package version ${C.version}, catalogue ${entry.academy.version}`);
    console.log(`${problems.length ? "FAIL" : "OK  "}  ${code}  ${z}  ${(buf.length / 1e6).toFixed(1)} MB${problems.length ? "\n      " + problems.join("\n      ") : ""}`);
  } catch (e) { problems.push(e.message); console.log(`FAIL  ${code}  ${z}\n      ${e.message}`); }
  if (problems.length) bad++; else ready.push({ z, code });
}
if (bad) { console.error(`\n${bad} package(s) not ready. Nothing was uploaded.`); process.exit(1); }
if (checkOnly) { console.log("\nChecked. Nothing uploaded (--check)."); process.exit(0); }
for (const { z, code } of ready) {
  const a = ["wrangler", "r2", "object", "put", `${BUCKET}/${code}.zip`, "--file", resolve(z), "--content-type", "application/zip", local ? "--local" : "--remote", "-c", "apps/learn/wrangler.jsonc"];
  if (persist) a.push("--persist-to", persist);
  execFileSync("npx", a, { stdio: "inherit" });
  console.log(`uploaded ${code}.zip`);
}
