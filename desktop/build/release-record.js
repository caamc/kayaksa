// The release record for the desktop app, used by .github/workflows/desktop.yml. No dependencies.
//
//   node release-record.js <dir> <version>   After a build. <dir> holds the two build artifacts (meet-Windows,
//       meet-macOS) and release/ with the SBOM. Checks every installer against the SHA-256 hash its build
//       job recorded, writes <dir>/release/SHA256SUMS.txt and prints release.json.
//   node release-record.js <dir> --publish   Before publishing a tested build. Checks again that both
//       systems' signatures were verified and that no file has changed since it was built, then writes
//       <dir>/publish/: what to upload and in which order, with the staged-rollout percentage in the
//       update files. Reads AUDIENCE, ROLLOUT, RUN_ID and BUILD_SHA from the environment.
//
// Staged rollout: electron-updater reads `stagingPercentage` from latest.yml / latest-mac.yml. Each
// installed app holds a random number of its own and takes the update only if that number falls inside
// the percentage, so 10 reaches about one app in ten and 0 reaches none.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const die = (m) => { console.error(`::error::${m}`); process.exit(1); };
const sha256 = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const INSTALLER = /\.(dmg|zip|exe|msi)$/;
const [dir, what] = process.argv.slice(2);
if (!dir || !what) die("Usage: release-record.js <dir> <version> | <dir> --publish");

/** Both builds, each file checked against the hash recorded when it was built. */
function builds() {
  const out = {};
  for (const os of ["Windows", "macOS"]) {
    const d = path.join(dir, `meet-${os}`), rec = path.join(d, `build-${os}.json`);
    if (!fs.existsSync(rec)) die(`The ${os} build is missing (${rec}).`);
    const b = JSON.parse(fs.readFileSync(rec, "utf8"));
    const present = fs.readdirSync(d).filter((f) => INSTALLER.test(f)).sort();
    if (!present.length) die(`The ${os} build has no installers.`);
    for (const f of present) {
      if (!b.sha256[f]) die(`${f} was not recorded when ${os} was built.`);
      if (sha256(path.join(d, f)) !== b.sha256[f]) die(`${f} has changed since it was built: its SHA-256 hash no longer matches.`);
    }
    for (const f of Object.keys(b.sha256)) if (!present.includes(f)) die(`${f} was built for ${os} but is missing now.`);
    out[os] = { ...b, dir: d, files: present };
  }
  if (out.Windows.version !== out.macOS.version || out.Windows.commit !== out.macOS.commit) die("The Windows and macOS builds are not of the same version and commit.");
  return out;
}

if (what !== "--publish") {
  const version = what, b = builds();
  if (b.Windows.version !== version) die(`Expected version ${version}, but the builds are ${b.Windows.version}.`);
  const rel = path.join(dir, "release");
  const sbom = fs.readdirSync(rel).find((f) => f.endsWith(".sbom.cdx.json"));
  if (!sbom) die("The SBOM is missing.");
  const all = { ...b.macOS.sha256, ...b.Windows.sha256 };
  const find = (os, re) => b[os].files.find((f) => re.test(f)) || null;
  const record = {
    version, at: new Date().toISOString(), commit: b.Windows.commit, run: String(b.Windows.run),
    electron: require("../package.json").devDependencies.electron,
    signed: { windows: b.Windows.signed === true, mac: b.macOS.signed === true },
    mac: find("macOS", /\.dmg$/), win: find("Windows", /x64\.exe$/), winArm: find("Windows", /arm64\.exe$/), msi: find("Windows", /\.msi$/),
    sha256: all, sbom: { file: sbom, sha256: sha256(path.join(rel, sbom)) },
  };
  fs.writeFileSync(path.join(rel, "SHA256SUMS.txt"), Object.keys(all).sort().map((f) => `${all[f]}  ${f}\n`).join("") + `${record.sbom.sha256}  ${sbom}\n`);
  process.stdout.write(JSON.stringify(record, null, 2) + "\n");
} else {
  const b = builds();
  const rel = path.join(dir, "meet-release", "release.json");
  if (!fs.existsSync(rel)) die("The release record of that build is missing.");
  const record = JSON.parse(fs.readFileSync(rel, "utf8"));
  const env = process.env, everyone = /^everyone/.test(env.AUDIENCE || ""), rollout = Number(env.ROLLOUT);
  if (env.RUN_ID && record.run !== String(env.RUN_ID)) die(`The release record belongs to run ${record.run}, not ${env.RUN_ID}.`);
  if (env.BUILD_SHA && record.commit !== env.BUILD_SHA) die("The release record is for a different commit than the build run.");
  if (!record.signed.windows || !record.signed.mac || !b.Windows.signed || !b.macOS.signed) die("This build is not signed on both systems. An unsigned build is for testing only and is never published.");
  for (const os of ["Windows", "macOS"]) for (const f of b[os].files) if (record.sha256[f] !== b[os].sha256[f]) die(`${f} does not match the release record.`);
  const beta = /-beta\./.test(record.version);
  if (everyone && beta) die("A beta build can only be published to testers.");
  if (everyone && !(Number.isInteger(rollout) && rollout >= 0 && rollout <= 100)) die("Rollout must be a whole number from 0 to 100.");

  const pub = path.join(dir, "publish");
  fs.mkdirSync(path.join(pub, "feeds"), { recursive: true });
  const files = [], feeds = [];
  for (const [os, folder, suffix] of [["macOS", "mac", "-mac"], ["Windows", "win", ""]]) {
    for (const f of fs.readdirSync(b[os].dir).filter((x) => INSTALLER.test(x) || x.endsWith(".blockmap")).sort()) files.push(`${folder}/${f}\t${path.join(b[os].dir, f)}`);
    const src = ["latest", "beta"].map((c) => path.join(b[os].dir, `${c}${suffix}.yml`)).find((p) => fs.existsSync(p));
    if (!src) die(`The ${os} build has no update file (latest${suffix}.yml).`);
    const text = fs.readFileSync(src, "utf8").split(/\r?\n/).filter((l) => !/^stagingPercentage:/.test(l)).join("\n").replace(/\n+$/, "") + "\n";
    if (!new RegExp(`^version: ['"]?${record.version.replace(/[.+]/g, "\\$&")}['"]?$`, "m").test(text)) die(`${path.basename(src)} is not for version ${record.version}.`);
    // Testers: the beta channel only. Everyone: the stable channel at the chosen percentage, and the beta channel in full
    // (people on beta are never left on something older than the stable release).
    const write = (channel, staged) => { const p = path.join(pub, "feeds", `${channel}${suffix}.yml`); fs.writeFileSync(p, staged == null ? text : `${text}stagingPercentage: ${staged}\n`); feeds.push(`${folder}/${channel}${suffix}.yml\t${p}`); };
    write("beta", null);
    if (everyone) write("latest", rollout);
  }
  fs.writeFileSync(path.join(pub, "files.tsv"), files.join("\n") + "\n");
  fs.writeFileSync(path.join(pub, "feeds.tsv"), feeds.join("\n") + "\n");
  // release.json is what the download page reads. It changes only when a build goes to everyone.
  if (everyone) fs.writeFileSync(path.join(pub, "release.json"), JSON.stringify({ ...record, publishedAt: new Date().toISOString(), rollout }, null, 2));
  fs.writeFileSync(path.join(pub, "summary.md"), [
    `### Meet by Kayak ${record.version} published to ${everyone ? `everyone, rollout ${rollout}%` : "testers (beta channel)"}`, "",
    `Built by run ${record.run} from commit ${record.commit}. Every file matched its recorded SHA-256 hash before upload.`, "",
    "```", ...Object.keys(record.sha256).sort().map((f) => `${record.sha256[f]}  ${f}`), "```", "",
    everyone ? "To widen the rollout, run this again with the same run ID and a higher percentage. To stop it, run it again with 0. See desktop/RELEASE.md." : "Installed apps set to the Beta channel will now update. The download page and the stable channel are unchanged.", "",
  ].join("\n"));
  console.log(fs.readFileSync(path.join(pub, "summary.md"), "utf8"));
}
