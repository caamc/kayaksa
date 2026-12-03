// The pinned inventory of checks. Each suite has a file in tests/e2e/inventory/ listing the checks it made
// when it was last pinned. The runner compares every run against it, so a check that has been removed or
// renamed shows up as a failure and has to be re-pinned in the same change, where a reviewer sees it.
// A count of checks going up proves nothing; a named check going missing is what this catches.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The names of the checks a suite printed: "PASS …" / "FAIL …" or "✓ …" / "✗ …". */
export const namesIn = (out) => (String(out).match(/^\s*(?:PASS |FAIL |✓ |✗ ).*/gm) || []).map((l) => l.trim().replace(/^(?:PASS|FAIL|✓|✗)\s+/, ""));

/**
 * A check's name without what changes from run to run: measured values in a trailing bracket, identifiers
 * made up for the run, and numbers. "a part that was sent twice is counted once (16777216 bytes)" and the
 * same check reporting another size are one check.
 */
export const normalise = (name) => String(name)
  .replace(/\s*\((?:[^()]|\([^()]*\))*\)\s*$/, "")                      // a trailing "(…)" holds what was measured
  .replace(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+/g, "<site>")
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
  .replace(/\b[a-z2-9]{3}-[a-z2-9]{4}-[a-z2-9]{3}\b/g, "<room>")
  .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b/gi, "<id>")
  .replace(/\d+(?:\.\d+)?/g, "#")
  .replace(/\s+/g, " ")
  .trim();

/** Normalised name → how many times it was seen. */
export const tally = (names) => { const m = new Map(); for (const n of names.map(normalise)) m.set(n, (m.get(n) || 0) + 1); return m; };

const HEAD = "# Checks this suite makes, pinned. Do not edit by hand: run `npm run e2e -- <suite> --pin` and review the difference.\n";
export const format = (t) => HEAD + [...t].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([n, c]) => (c > 1 ? `${c}x ${n}` : n)).join("\n") + "\n";
export const parse = (text) => {
  const m = new Map();
  for (const line of String(text).split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const x = line.match(/^(\d+)x (.*)$/);
    m.set(x ? x[2] : line, x ? Number(x[1]) : 1);
  }
  return m;
};

/** What a run is missing against the pinned list, and what it has that is not pinned yet. */
export function compare(pinned, seen) {
  const missing = [], added = [];
  for (const [n, c] of pinned) { const got = seen.get(n) || 0; if (got < c) missing.push(c - got > 1 || c > 1 ? `${n} (${got} of ${c})` : n); }
  for (const [n, c] of seen) { const had = pinned.get(n) || 0; if (c > had) added.push(had ? `${n} (${c}, was ${had})` : n); }
  return { missing, added };
}

export const fileFor = (dir, suite) => join(dir, `${suite}.txt`);
export const read = (dir, suite) => (existsSync(fileFor(dir, suite)) ? parse(readFileSync(fileFor(dir, suite), "utf8")) : null);
export const pin = (dir, suite, seen) => { mkdirSync(dir, { recursive: true }); writeFileSync(fileFor(dir, suite), format(seen)); };
