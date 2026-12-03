// Unit tests for Confluence: the released issue, the draft December 2026 issue and the December articles.
// The draft is rendered here, straight from the code, because no public page serves a draft. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";

const bundle = (src, name) => {
  const out = join(tmpdir(), `${name}-${process.pid}.mjs`);
  buildSync({ entryPoints: [new URL(src, import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  return import(out);
};
const M = await bundle("../../apps/www/src/magazine.ts", "magazine");
const DATA = JSON.parse(readFileSync(new URL("../../apps/www/src/site-data.json", import.meta.url), "utf8"));
const ORIGIN = "https://www.kayaksa.com";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const DEC = ["gst-e-invoicing-reverse-charge", "uae-e-invoicing-three-changes", "csr-draft-rules-what-counts", "exporting-services-new-paperwork"];
const CAST = /Ram|Shyam|Sita|Geeta|John|Johnny|Janardan/;

test("issues: only Issue 01 is released; December 2026 is a draft that no public list includes", () => {
  assert.deepEqual(Object.keys(M.BUILT_IN), ["2026-11"]);
  assert.deepEqual(Object.keys(M.DRAFTS), ["2026-12"]);
  assert.equal(M.BUILT_IN["2026-11"].issue, "Issue 01");
  const E = M.DRAFTS["2026-12"];
  assert.equal(E.issue, "Issue 02");
  assert.equal(E.month, "December 2026");
  assert.equal(E.period, "25 October – 25 November 2026");
  assert.equal(M.issueNumber(M.BUILT_IN["2026-11"]), 1);
  assert.equal(M.issueNumber(E), 2);
});

test("Issue 01 still renders as before: number 1 and its own notice date", () => {
  const { html, title } = M.magazinePage(M.BUILT_IN["2026-11"], ORIGIN);
  assert.equal(title, "Confluence, November 2026: Calibrated");
  assert.ok(html.includes('"issueNumber":"1"'));
  assert.ok(html.includes("Nº 01 · NOVEMBER 2026"));
  assert.ok(html.includes("as available on 25 October 2026"));
  assert.ok(!html.includes("PREVIEW · NOT RELEASED"));
});

test("the December 2026 draft renders as Issue 02, with every story and every source", () => {
  const E = M.DRAFTS["2026-12"];
  const { html, title } = M.magazinePage(E, ORIGIN, { preview: true });
  assert.equal(title, `Confluence, December 2026: ${E.coverTitle}`);
  assert.ok(html.includes("PREVIEW · NOT RELEASED") && html.includes('content="noindex,nofollow"'), "a draft is marked as a preview and kept out of search");
  assert.ok(html.includes('"issueNumber":"2"'));
  assert.ok(html.includes("Nº 02 · DECEMBER 2026"));
  assert.ok(html.includes("Covering 25 Oct – 25 Nov 2026"));
  assert.ok(html.includes("as available on 25 November 2026") && !html.includes("as available on 25 October 2026"), "the notice carries this issue's date");
  assert.ok(html.includes("Next issue: January 2027, covering 25 November – 25 December"));
  assert.equal(E.stories.length, 4);
  for (const s of E.stories) {
    assert.ok(html.includes(`<h2 class="st-h">${esc(s.title)}</h2>`) || html.includes(`<h2 class="st-h big">${esc(s.title)}</h2>`), `story "${s.title}" is on a page`);
    assert.ok(s.sources.length >= 2, `"${s.title}" lists its sources`);
    for (const [t, u] of s.sources) {
      assert.match(u, /^https:\/\//);
      assert.ok(html.includes(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>`), `source "${t}" is printed with its link`);
    }
  }
  assert.equal((html.match(/<b>Sources<\/b>/g) || []).length, 4);
});

test("the December 2026 draft follows the desk's rules for a story", () => {
  const E = M.DRAFTS["2026-12"];
  for (const s of E.stories) {
    assert.ok(/^In this scenario, our perspective is that /.test(s.perspective[0]), `"${s.title}" starts from the scenario`);
    assert.match(s.scenario.join(" "), CAST);
    assert.equal(s.perspective.length, 3);
    assert.equal(s.questions.length, 3);
    assert.ok(s.facts.length >= 3 && s.facts.length <= 6);
    for (const f of s.facts) assert.ok(f.text.split(/\s+/).length < 60, `a fact in "${s.title}" is under 60 words`);
    for (const p of s.perspective) assert.ok(p.split(/\s+/).length < 90, `a perspective paragraph in "${s.title}" is under 90 words`);
    if (s.pull) assert.ok(s.perspective.join(" ").includes(s.pull), "a pull quote is lifted from the perspective, never new");
  }
  assert.equal(E.agenda.length, 6);
  assert.equal(E.numbers.length, 8);
  const text = JSON.stringify(E).toLowerCase();
  assert.ok(!/counterfeit|piracy|fake goods/.test(text));
  assert.ok(!/\b(buy|sell|hold) (rating|recommendation|the stock|shares)\b|target price|multibagger/.test(text));
  assert.ok(!text.includes("—"), "no em dashes");
});

test("the December articles carry the same fields as November's, and their sources", () => {
  const nov = DATA.articles.find((a) => a.id === "uae-e-invoicing-january");
  for (const id of DEC) {
    const a = DATA.articles.find((x) => x.id === id);
    assert.ok(a, `${id} is in the articles`);
    assert.deepEqual(Object.keys(a), Object.keys(nov));
    assert.equal(a.published_at, "2026-12-03");
    assert.ok(DATA.sections.some((s) => s[0] === a.section), `${id} sits in an existing section`);
    assert.ok(DATA.clusters.some((c) => c.id === a.cluster), `${id} sits in an existing cluster`);
    assert.ok(a.sources.length >= 2);
    for (const s of a.sources) { assert.equal(s.length, 2); assert.match(s[1], /^https:\/\//); }
    assert.ok(a.body.some((p) => p.startsWith("## ")) && !a.body.join(" ").includes("—"));
    assert.ok(M.DRAFTS["2026-12"].stories.some((s) => s.id === id), `${id} is also a story in the draft issue`);
  }
  const ids = DATA.articles.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length, "article ids are unique");
  for (const id of ["growth-and-risk", "dpdp-six-months-to-go", "listing-abroad-wider-door", "uae-e-invoicing-january", "why-confluence"]) assert.ok(ids.includes(id), `${id} is still there`);
});
