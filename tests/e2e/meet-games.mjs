// End-to-end checks for the seven Kayak table games: each is created, started against Kayak AI,
// played for several turns (a human seat and AI seats), and checked for script errors.
// Also checks two colleagues see the same game state. Run against the meet worker on :8704:
//   node tests/e2e/meet-games.mjs [shotdir]
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import fs from "node:fs";
import crypto from "node:crypto";

const BASE = process.env.MEET_URL || "http://localhost:8704";
const SHOTS = process.argv[2] || "";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
import { KEY } from "./lib/meet.mjs"; // this run's signing key (npm run e2e), or the one in apps/meet/.dev.vars
let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) { pass++; console.log("  ✓", msg); } else { fail++; console.log("  ✗", msg); } };
const b64u = (b) => Buffer.from(b).toString("base64url");
const signMeet = (claims) => { const body = b64u(JSON.stringify(claims)); return `${body}.${b64u(crypto.createHmac("sha256", KEY).update(body).digest())}`; };
const shot = async (p, n) => SHOTS && p.screenshot({ path: `${SHOTS}/${n}.png` });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch();
const errs = [];
async function employee(name, email) {
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage(); p.on("pageerror", (e) => errs.push(name + ": " + e.message));
  p.on("dialog", (d) => d.accept("E"));
  await p.goto(`${BASE}/auth/sso?t=${encodeURIComponent(signMeet({ r: "sso", role: "member", n: name, e: email, x: Date.now() + 60000, j: crypto.randomUUID() }))}`);
  await p.waitForSelector(".rail");
  return p;
}
const A = await employee("Anuj Agarwal", "anuj@kayaksa.com");
const R = await employee("Ria Mehta", "ria@kayaksa.com");
const create = (p, kind, mode) => p.evaluate(async ([kind, mode]) => (await (await fetch("/api/ws/kayakers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, mode }) })).json()).id, [kind, mode]);
const status = (p) => p.$eval("#tbStatus", (e) => e.textContent).catch(() => "");
const logLen = (p) => p.$$eval(".tb-log div", (d) => d.length).catch(() => 0);

console.log("Hub");
await A.goto(`${BASE}/app#kayakers`); await A.waitForSelector(".kx-game");
ok((await A.$$(".kx-game")).length === 10, "the hub lists ten games");
await shot(A, "g00-hub");

// One human move per game, by clicking what a person would click.
const human = {
  ttt: async (p) => { const b = await p.$(".tc:not([disabled])"); await b?.click(); },
  snakes: async (p) => { await p.click("#slRoll"); },
  ludo: async (p) => { if (await p.$("#ldRoll")) await p.click("#ldRoll"); else { const t = await p.$("[data-tok]"); await t?.click({ force: true }); } },
  flip: async (p) => { const ok = await p.$(".fl-hand [data-id]:not([aria-disabled])"); if (ok) { await ok.click(); const pick = await p.waitForSelector(".fl-pick [data-c]", { timeout: 800 }).catch(() => null); if (pick) await pick.click(); } else await p.click("#fDeck"); },
  // Choosing a card redraws the whole hand, so each card is looked up afresh by its place in the hand: a
  // handle taken before the redraw points at a button that is no longer on the page. A card with nothing to
  // play (a Cut while no rival chip is on the board) is put back and the next card is tried. This used to
  // go back to the first card through a stale handle, fail with "not attached", and be retried from the
  // first card for ever: whenever the deal put a Cut first (about 1 deal in 17), no turn was ever taken.
  rows: async (p) => {
    const n = await p.$$eval(".rc", (c) => c.length);
    for (let k = 0; k < n; k++) {
      const card = `.rc[data-k="${k}"]`;
      if (!(await p.$(`${card}.sel`))) await p.click(card); // an earlier pass may have left it chosen
      await sleep(80);
      const t = await p.$(".rt.can"); if (t) { await t.click(); return true; }
      if (await p.$("#rDead")) { await p.click("#rDead"); return true; }
      if (await p.$(`${card}.sel`)) await p.click(`${card}.sel`); // nothing to play with this card: put it back
    }
    return false; // no card in the hand could be played
  },
  estates: async (p) => { const b = await p.$('[data-m="roll"]') || await p.$('[data-m="buy"]:not([disabled])') || await p.$('[data-m="end"]') || await p.$('[data-m="skip"]'); await b?.click(); },
  words: async (p) => { await p.click("#wPass"); },
};
/** Plays up to eight turns for the person at the table, as the game hands them the turn. Returns how many were taken. */
async function takeTurns(kind) {
  await A.waitForSelector(".gm-seat.turn", { timeout: 10000 }).catch(() => {});
  let moves = 0;
  for (let i = 0; i < 40 && moves < 8; i++) {
    const s = await status(A);
    if (/wins|draw|Game over|out!/i.test(s)) break;
    // The board can redraw under the hand (Kayak AI moves, a card is dealt): the piece just looked up is then
    // gone from the page. That is not a fault; the turn is simply taken again on the next pass.
    // A turn is counted only when something was played (a game's function returns false when nothing could be).
    if (s.includes("your turn")) { try { if ((await human[kind](A)) !== false) moves++; } catch (e) { if (!/not attached|detached|Timeout/i.test(String(e.message))) throw e; } await sleep(400); }
    else await sleep(500);
  }
  await sleep(1500);
  return moves;
}
for (const kind of ["ttt", "snakes", "ludo", "flip", "rows", "estates", "words"]) {
  console.log(kind);
  const id = await create(A, kind, "ai");
  await A.goto(`${BASE}/kayakers/${id}`);
  await A.waitForSelector("#tbStart", { timeout: 20000 });
  // Start is sent over the table's live connection. Pressed before that is open, the page says "Reconnecting…
  // try again in a moment" and nothing starts, so wait for the Live mark as a person would (a slow machine
  // can draw the lobby first).
  await A.waitForSelector('#kxStatus[data-s="on"]', { timeout: 20000 });
  ok((await A.$eval(".tb-brand small", (e) => e.textContent)).includes("Designed and developed by Kayak"), `${kind}: branded as Kayak's`);
  await shot(A, `g-${kind}-lobby`);
  await A.click("#tbStart");
  const moves = await takeTurns(kind);
  ok(moves > 0 || /wins|draw/i.test(await status(A)), `${kind}: you can take turns (${moves})`);
  ok((await logLen(A)) >= 2 || kind === "ttt", `${kind}: moves are logged`);
  if (kind !== "ttt" && kind !== "words") ok(/Kayak AI/.test(await A.$eval("#tbSeats", (e) => e.textContent)), `${kind}: Kayak AI is playing`);
  await shot(A, `g-${kind}-play`);
  // A colleague who opens the link sees the same game.
  await R.goto(`${BASE}/kayakers/${id}`); await R.waitForSelector(".gm-seat", { timeout: 10000 });
  await sleep(800);
  ok((await status(R)).replace(/ · your turn/, "") === (await status(A)).replace(/ · your turn/, ""), `${kind}: a colleague sees the same state`);
}

// Kayak Rows with a chosen deal: the first card in the hand is a Cut, which has nothing to remove on an empty
// board. The shuffle comes from the seed the Start button draws, so the seed is fixed for this one game.
// (Seed 5 deals Cut first with the present deck and shuffle. If either changes, the first check below fails
// and says so: find another seed whose first card is a Cut and put it here.)
console.log("rows, with a Cut dealt as the first card");
{
  const id = await create(A, "rows", "ai");
  await A.goto(`${BASE}/kayakers/${id}`);
  await A.waitForSelector("#tbStart", { timeout: 20000 });
  await A.waitForSelector('#kxStatus[data-s="on"]', { timeout: 20000 });
  await A.evaluate((seed) => { const real = crypto.getRandomValues.bind(crypto); crypto.getRandomValues = (a) => { real(a); if (a instanceof Uint32Array && a.length === 1) a[0] = seed; return a; }; }, 5);
  await A.click("#tbStart");
  await A.waitForSelector(".rc", { timeout: 10000 }).catch(() => {});
  const first = await A.$eval('.rc[data-k="0"]', (e) => e.textContent).catch(() => "");
  ok(/^Cut/.test(first), `rows: the deal chosen for this check puts a Cut first (the first card is "${first.slice(0, 20)}")`);
  const moves = await takeTurns("rows");
  ok(moves > 0 && (await logLen(A)) >= 2, `rows: a Cut that cannot be played yet does not stop the player taking turns (${moves})`);
}

console.log("Two colleagues, Tic Tac Toe");
const id = await create(A, "ttt", "team");
await A.goto(`${BASE}/kayakers/${id}`); await R.goto(`${BASE}/kayakers/${id}`);
await A.waitForSelector('[data-seat="p1"]'); await A.click('[data-seat="p1"]');
await R.waitForSelector('[data-seat="p2"]'); await R.click('[data-seat="p2"]');
await sleep(500); await A.waitForSelector('#kxStatus[data-s="on"]', { timeout: 20000 }); await A.selectOption("#tbAi", "0"); await A.click("#tbStart");
await A.waitForSelector(".tc:not([disabled])");
const seq = [[A, 0], [R, 3], [A, 1], [R, 4], [A, 2]];
for (const [p, i] of seq) { await p.waitForSelector(`.tc[data-i="${i}"]:not([disabled])`, { timeout: 5000 }).catch(() => {}); await p.click(`.tc[data-i="${i}"]`); await sleep(400); }
await sleep(600);
ok(/Crosses win/.test(await status(R)), "the winner shows on both screens");
await shot(R, "g-ttt-two");

console.log(`\n${pass} passed, ${fail} failed`);
if (errs.length) console.log("Page errors:\n  " + [...new Set(errs)].join("\n  "));
await browser.close();
process.exit(fail || errs.length ? 1 : 0);
