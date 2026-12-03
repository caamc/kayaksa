// Reads the fuses out of a PACKAGED app and checks them against what electron-builder.yml asks for.
//
//   node test/fuses.js "dist/win-unpacked/Meet by Kayak.exe"
//   node test/fuses.js "dist/mac-universal/Meet by Kayak.app"
//
// Fuses are switches inside the Electron program file itself, set when the app is packaged; they cannot
// be changed by a setting, an environment variable or a command-line argument afterwards. A run from
// source (npm start, test/runtime.js) uses Electron as downloaded, with every fuse at its default, so
// this check only means something for a packaged build. The Desktop app workflow runs it on both systems.
//
// No dependencies: the fuse "wire" is a marker in the file followed by one character per fuse
// ("1" on, "0" off, "r" removed from this version of Electron). A universal macOS app has one per chip.
const fs = require("fs");
const path = require("path");

const SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
// The order is fixed by Electron (FuseV1Options in @electron/fuses).
const NAMES = ["runAsNode", "enableCookieEncryption", "enableNodeOptionsEnvironmentVariable", "enableNodeCliInspectArguments", "enableEmbeddedAsarIntegrityValidation",
  "onlyLoadAppFromAsar", "loadBrowserProcessSpecificV8Snapshot", "grantFileProtocolExtraPrivileges", "wasmTrapHandlers"];
// What a release must have. `null` means "left as Electron ships it".
const WANT = { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, onlyLoadAppFromAsar: true,
  enableEmbeddedAsarIntegrityValidation: true, grantFileProtocolExtraPrivileges: false, enableCookieEncryption: null, loadBrowserProcessSpecificV8Snapshot: null, wasmTrapHandlers: null };

function binaryOf(p) {
  if (!p.endsWith(".app")) return p;
  const fw = path.join(p, "Contents", "Frameworks", "Electron Framework.framework");
  for (const c of [path.join(fw, "Versions", "A", "Electron Framework"), path.join(fw, "Electron Framework")]) if (fs.existsSync(c)) return c;
  throw new Error(`No Electron Framework inside ${p}`);
}
/** Every fuse wire in the file: [{ name: true | false | "removed" }]. */
function readFuses(file) {
  const buf = fs.readFileSync(binaryOf(file)), wires = [];
  for (let at = buf.indexOf(SENTINEL); at !== -1; at = buf.indexOf(SENTINEL, at + 1)) {
    const version = buf[at + SENTINEL.length], length = buf[at + SENTINEL.length + 1];
    if (version !== 1 || !length || length > 64) continue; // the marker also appears as plain text elsewhere in the file
    const wire = {};
    for (let i = 0; i < length; i++) { const c = String.fromCharCode(buf[at + SENTINEL.length + 2 + i]); wire[NAMES[i] || `fuse${i}`] = c === "1" ? true : c === "0" ? false : c === "r" ? "removed" : `unknown(${c})`; }
    wires.push(wire);
  }
  return wires;
}
module.exports = { readFuses, WANT, NAMES };

if (require.main === module) {
  const target = process.argv[2];
  if (!target) { console.error('Usage: node test/fuses.js "<packaged app or its program file>" [--show]'); process.exit(2); }
  const wires = readFuses(target);
  if (!wires.length) { console.error(`No fuses found in ${target}. Is it an Electron program?`); process.exit(1); }
  let bad = 0;
  wires.forEach((w, n) => {
    console.log(`Fuses${wires.length > 1 ? ` (${n + 1} of ${wires.length})` : ""} in ${target}:`);
    for (const [name, value] of Object.entries(w)) {
      const want = WANT[name], ok = want == null || value === want;
      if (!ok && !process.argv.includes("--show")) bad++;
      console.log(`  ${ok ? "ok  " : "FAIL"}  ${name} = ${value}${want == null ? "" : ` (must be ${want})`}`);
    }
  });
  if (bad) { console.error(`${bad} fuse(s) are not as a release needs them.`); process.exit(1); }
}
