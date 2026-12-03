// The pinned inventory of end-to-end checks (tests/e2e/lib/inventory.mjs): what counts as the same check
// from one run to the next, and what a run is told when a pinned check did not happen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { namesIn, normalise, tally, compare, format, parse } from "../e2e/lib/inventory.mjs";

test("check names are read from both styles of suite output, and nothing else is", () => {
  const out = ["Recording", "PASS a part number of 0 is refused", "  ✓ ttt: you can take turns (3)", "FAIL the host is told it was saved", "  ✗ a colleague sees the same state",
    "   note: parts received 5.00 / 1.20 MiB", "PASSING is not a check", ""].join("\n");
  assert.deepEqual(namesIn(out), ["a part number of 0 is refused", "ttt: you can take turns (3)", "the host is told it was saved", "a colleague sees the same state"]);
});

test("what was measured in a run does not make it a different check", () => {
  const same = (a, b) => assert.equal(normalise(a), normalise(b), `${a} / ${b}`);
  same("a part that was sent twice is counted once (16777216 bytes)", "a part that was sent twice is counted once (15728640 bytes)");
  same("ttt: you can take turns (3)", "ttt: you can take turns (8)");
  same("signed-out request to /files/e077b93600474b6dbbdc116f is refused", "signed-out request to /files/0a1b2c3d4e5f60718293a4b5 is refused");
  same("the page goes to the workspace (http://localhost:8704/app)", "the page goes to the workspace (http://localhost:8711/app)");
  same("a client cannot open /api/ws/meetings/abc-defg-hjk", "a client cannot open /api/ws/meetings/xyz-2345-mnp");
  same("markup is shown as text, never run ({\"xss\":0,\"injected\":0})", "markup is shown as text, never run ({\"xss\":0,\"injected\":0,\"handlers\":0})");
  same("people can read in 102 languages, including 14 Indian languages", "people can read in 104 languages, including 14 Indian languages");
});

test("different checks stay different", () => {
  const differ = (a, b) => assert.notEqual(normalise(a), normalise(b), `${a} / ${b}`);
  differ("desk product: one main heading and a language (h1=1)", "desk download: one main heading and a language (h1=1)");
  differ("ttt: you can take turns (3)", "ludo: you can take turns (8)");
  differ("signed-out request to /api/ws/boot is refused", "signed-out request to /api/ws/people is refused");
  differ("a removed guest cannot come back", "an admitted guest is not sent back to the waiting room");
  assert.equal(normalise("the feedback page works"), "the feedback page works", "an ordinary word is not mistaken for an identifier");
  assert.equal(normalise("a deadbeef is fine"), "a deadbeef is fine", "a short word of hex letters is left alone");
});

test("a pinned list survives being written and read back", () => {
  const t = tally(["one", "two (1)", "two (2)", "three"]);
  assert.deepEqual([...parse(format(t))].sort(), [...t].sort());
  assert.match(format(t), /^# /, "the file says how it is made");
  assert.match(format(t), /\n2x two\n/, "a check made twice is recorded as twice");
});

test("a pinned check that did not run is reported, by name", () => {
  const pinned = tally(["the host is told it was saved", "a part number of 0 is refused", "two (1)", "two (2)"]);
  assert.deepEqual(compare(pinned, tally(["the host is told it was saved", "a part number of 0 is refused", "two (5)", "two (6)"])), { missing: [], added: [] });
  const r = compare(pinned, tally(["a part number of 0 is refused", "two (5)", "a new check"]));
  assert.deepEqual(r.missing, ["the host is told it was saved", "two (1 of 2)"]);
  assert.deepEqual(r.added, ["a new check"]);
});

test("more of the same check is new, not missing", () => {
  const r = compare(tally(["x", "y"]), tally(["x", "x", "y", "z"]));
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.added, ["x (2, was 1)", "z"]);
});

test("a renamed check shows as one missing and one new", () => {
  const r = compare(tally(["the next day the right code signs the client in"]), tally(["after recovery the right code signs the client in"]));
  assert.equal(r.missing.length, 1);
  assert.equal(r.added.length, 1);
});
