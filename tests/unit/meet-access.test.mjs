// Unit tests for who may join a Meet by Kayak meeting (packages/core/src/meetaccess.ts): the whole policy
// table, every kind of asker against every class of meeting, invited and not, with the waiting-room switch
// on and off, for breakout rooms, and for administrators (who get nothing for being administrators).
// Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(tmpdir(), `meet-access-${process.pid}.mjs`);
buildSync({ entryPoints: [new URL("../../packages/core/src/meetaccess.ts", import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
const A = await import(out);

const CLASSES = ["open", "org", "private", "confidential"];
const HOST = "host@kayaksa.com";
const KAYAK_HOST = { kind: "employee", org: null };
const meeting = (access, extra = {}) => ({ id: "abc-defg-hjk", access, host_email: HOST, invitees: JSON.stringify(["invited.staff@kayaksa.com", "invited.client@acme.example"]), channel_id: null, parent_id: null, lobby: 0, ...extra });
const staff = (email, extra = {}) => ({ email, kind: "employee", org: null, ...extra });
const client = (email, org) => ({ email, kind: "client", org });
const ask = (access, who, extra = {}, parent = null) => A.decideAccess(meeting(access, extra), parent, { host: KAYAK_HOST, ...who });
const is = (d, outcome, role, why) => { assert.equal(d.outcome, outcome, why); assert.equal(d.role, role, why); };
/** What the meeting room does with a decision, for a given state of the room. */
const waits = (d, { lobbyOn = false, hostHere = true, locked = false, readmitted = false, removed = false } = {}) =>
  A.holdsInLobby({ role: d.role, mustWait: d.outcome === "W", removed, readmitted, lobbyOn, locked, hostHere });

test("classes: four of them; anything unreadable counts as private; defaults follow the kind of meeting", () => {
  assert.deepEqual([...A.ACCESS], CLASSES);
  for (const v of [undefined, null, "", "PUBLIC", "Open", 1, {}]) assert.equal(A.accessOf(v), "private");
  assert.equal(A.defaultAccess("townhall"), "org");
  assert.equal(A.defaultAccess("webinar"), "open");
  for (const k of ["meeting", "client", "call", undefined]) assert.equal(A.defaultAccess(k), "private");
  assert.equal(A.ACCESS_LABEL.confidential, "Highly confidential");
});

test("row 1: the signed-in host joins directly as host, in every class", () => {
  for (const c of CLASSES) { const d = ask(c, { account: staff(HOST) }); is(d, "D", "host", c); assert.equal(d.reason, "host"); assert.equal(waits(d, { lobbyOn: true, hostHere: false }), false); }
  assert.equal(ask("private", { account: staff("HOST@Kayaksa.com ") }).outcome, "D", "the comparison ignores case and stray spaces");
});

test("row 2: someone signed in and invited is let in by the waiting-room switch, in every class", () => {
  for (const c of CLASSES) {
    const s = ask(c, { account: staff("invited.staff@kayaksa.com") });
    is(s, "L", "member", `${c}: invited staff`); assert.equal(s.reason, "invited");
    assert.equal(waits(s, { lobbyOn: true }), false, `${c}: staff are members, who never wait`);
    const g = ask(c, { account: client("invited.client@acme.example", "Acme Ltd") });
    is(g, "L", "guest", `${c}: invited client`);
    assert.equal(waits(g, { lobbyOn: true }), true, `${c}: an invited client waits when the switch is on`);
    assert.equal(waits(g, { lobbyOn: false }), false, `${c}: …and walks in when it is off`);
    assert.equal(waits(g, { lobbyOn: false, hostHere: false }), true, `${c}: …but not before a host has arrived`);
  }
});

test("row 2: a member of the meeting's conversation counts as invited", () => {
  for (const c of CLASSES) {
    is(ask(c, { account: staff("colleague@kayaksa.com"), inConversation: true }, { channel_id: "ch1", invitees: "[]" }), "L", "member", c);
    is(ask(c, { account: client("someone@acme.example", "Acme Ltd"), inConversation: true }, { channel_id: "ch1", invitees: "[]" }), "L", "guest", c);
  }
  is(ask("private", { account: staff("colleague@kayaksa.com"), inConversation: false }, { channel_id: "ch1", invitees: "[]" }), "R", null, "not in the conversation, not on the list");
});

test("row 3: signed in, not invited, same organisation as the host", () => {
  const who = { account: staff("colleague@kayaksa.com") };
  const open = ask("open", who); is(open, "L", "guest", "open: an ordinary attendee"); assert.equal(open.reason, "open");
  assert.equal(waits(open, { lobbyOn: true }), true); assert.equal(waits(open, { lobbyOn: false }), false);
  const org = ask("org", who); is(org, "D", "member", "organisation: straight in"); assert.equal(org.reason, "same_org");
  assert.equal(waits(org, { lobbyOn: true, hostHere: false }), false);
  is(ask("private", who), "R", null, "private"); assert.equal(ask("private", who).reason, "not_invited");
  is(ask("confidential", who), "R", null, "highly confidential");
});

test("row 4: signed in, not invited, another organisation", () => {
  const who = { account: client("stranger@beta.example", "Beta LLC") };
  is(ask("open", who), "L", "guest", "open: an ordinary attendee");
  for (const c of ["org", "private", "confidential"]) is(ask(c, who), "R", null, c);
});

test("same organisation is compared properly", () => {
  const acmeHost = { kind: "client", org: "Acme Ltd" };
  const org = (account, host) => A.decideAccess(meeting("org", { host_email: "boss@acme.example", invitees: "[]" }), null, { account, host }).outcome;
  assert.equal(org(client("colleague@acme.example", "  acme   LTD "), acmeHost), "D", "a client host's own organisation, whatever the spacing and case");
  assert.equal(org(client("other@beta.example", "Beta LLC"), acmeHost), "R", "another client organisation");
  assert.equal(org(staff("someone@kayaksa.com"), acmeHost), "R", "Kayak staff are not in a client's organisation");
  assert.equal(org(client("x@nowhere.example", null), acmeHost), "R", "a client with no organisation matches nobody");
  assert.equal(org(client("x@nowhere.example", ""), { kind: "client", org: "" }), "R", "…not even another client with none");
  assert.equal(org(client("x@nowhere.example", null), KAYAK_HOST), "R", "a client with a blank organisation is not Kayak");
  assert.equal(org(client("x@fake.example", "kayak"), KAYAK_HOST), "R", "a client whose organisation was typed as Kayak is still not Kayak staff");
  assert.equal(org(staff("someone@kayaksa.com", { org: "Advisory" }), KAYAK_HOST), "D", "Kayak staff are one organisation whatever their org text says");
  assert.equal(org(staff("someone@kayaksa.com"), null), "R", "nothing known about the host: not the same organisation");
  assert.equal(A.sameOrg(null, null), false);
});

test("row 5: a host link opens every class but Highly confidential, where it needs a session of the same account", () => {
  const link = { role: "host", email: HOST };
  for (const c of ["open", "org", "private"]) { const d = ask(c, { link }); is(d, "D", "host", c); assert.equal(d.via, "link"); }
  const alone = ask("confidential", { link }); is(alone, "R", null, "the link alone"); assert.equal(alone.reason, "link_refused");
  is(ask("confidential", { link, account: staff("colleague@kayaksa.com") }), "R", null, "…or beside somebody else's session");
  is(ask("confidential", { link, account: staff(HOST) }), "D", "host", "…beside the host's own session it is row 1");
  const creator = { role: "host", email: "creator@kayaksa.com" };
  is(ask("confidential", { link: creator, account: staff("creator@kayaksa.com") }), "D", "host", "the person who scheduled it, with their own session");
  is(ask("confidential", { link: { role: "host" }, account: staff("colleague@kayaksa.com") }), "R", null, "a host link that names nobody proves nothing");
});

test("row 6: a member link with an email", () => {
  const invited = { role: "member", email: "invited.staff@kayaksa.com" }, other = { role: "member", email: "colleague@kayaksa.com" };
  for (const l of [invited, other]) { is(ask("open", { link: l }), "D", "member", "open"); is(ask("org", { link: l }), "D", "member", "organisation"); }
  is(ask("private", { link: invited }), "D", "member", "private: the email is invited now");
  is(ask("private", { link: { role: "member", email: HOST } }), "D", "member", "private: the email is the host's");
  is(ask("private", { link: { role: "member", email: "colleague@kayaksa.com", inConversation: true } }, { channel_id: "ch1" }), "D", "member", "private: the account is in the meeting's conversation");
  const no = ask("private", { link: other }); is(no, "R", null, "private: the email is not invited"); assert.equal(no.reason, "link_not_invited");
  is(ask("private", { link: invited }, { invitees: "[]" }), "R", null, "private: taken off the invitee list, the link is dead");
  is(ask("private", { link: { role: "member" } }), "R", null, "private: a member link that names nobody");
  for (const l of [invited, other]) { const d = ask("confidential", { link: l }); is(d, "R", null, "highly confidential"); assert.equal(d.reason, "link_refused"); }
});

test("row 7: a personal guest link (it carries the invitee's email)", () => {
  const mine = { role: "guest", email: "invited.client@acme.example" }, old = { role: "guest", email: "removed@acme.example" };
  const open = ask("open", { link: mine }); is(open, "L", "guest", "open");
  assert.equal(waits(open, { lobbyOn: false }), false); assert.equal(waits(open, { lobbyOn: true }), true);
  for (const c of ["org", "private"]) {
    const d = ask(c, { link: mine }); is(d, "W", "guest", c);
    assert.equal(waits(d, { lobbyOn: false }), true, `${c}: waits although the switch is off`);
    assert.equal(waits(d, { lobbyOn: true }), true, `${c}: waits with the switch on`);
    assert.equal(waits(d, { lobbyOn: false, readmitted: true }), false, `${c}: once admitted, a dropped connection comes straight back`);
    assert.equal(waits(d, { lobbyOn: false, readmitted: true, removed: true }), true, `${c}: someone the host removed waits whatever ticket they hold`);
  }
  is(ask("org", { link: old }), "W", "guest", "organisation: any personal link waits");
  const dead = ask("private", { link: old }); is(dead, "R", null, "private: only while the email is on the invitee list"); assert.equal(dead.reason, "link_not_invited");
  is(ask("private", { link: { role: "guest", email: "someone@acme.example", inConversation: true } }, { channel_id: "ch1", invitees: "[]" }), "R", null, "private: a personal link is for the invitee list, not the conversation");
  is(ask("confidential", { link: mine }), "R", null, "highly confidential");
});

test("row 8: a guest link with no email (the generic guest link, a screen being cast to)", () => {
  const link = { role: "guest" };
  is(ask("open", { link }), "L", "guest", "open");
  for (const c of ["org", "private"]) { const d = ask(c, { link }); is(d, "W", "guest", c); assert.equal(waits(d, { lobbyOn: false, hostHere: true }), true); }
  is(ask("confidential", { link }), "R", null, "highly confidential");
});

test("row 9: no session and no link is no answer at all, in every class", () => {
  for (const c of CLASSES) { const d = ask(c, {}); is(d, "R", null, c); assert.equal(d.reason, "no_credentials"); assert.equal(d.via, null); }
  is(ask("open", { account: null, link: null }), "R", null, "open");
  is(ask("open", { account: { email: "", kind: "employee" } }), "R", null, "an account with no email is nobody");
});

test("a link and a session together: the better of the two stands, never something neither would give", () => {
  const guestLink = { role: "guest" };
  is(ask("private", { account: staff(HOST), link: guestLink }), "D", "host", "the host stays host whatever link is in the address");
  is(ask("private", { account: staff("colleague@kayaksa.com"), link: guestLink }), "W", "guest", "an uninvited colleague on the guest link waits like any guest");
  is(ask("private", { account: client("invited.client@acme.example", "Acme Ltd"), link: guestLink }), "L", "guest", "an invited person is not sent to wait by a guest link");
  is(ask("confidential", { account: staff("colleague@kayaksa.com"), link: { role: "member", email: "colleague@kayaksa.com" } }), "R", null, "two refusals stay a refusal");
  is(ask("confidential", { account: staff("invited.staff@kayaksa.com"), link: guestLink }), "L", "member", "invited and signed in: the useless link changes nothing");
  is(ask("open", { account: client("stranger@beta.example", "Beta LLC"), link: { role: "member", email: "colleague@kayaksa.com" } }), "D", "member", "a member link still works beside another session");
});

test("the waiting-room switch on the meeting row never changes the decision itself", () => {
  const askers = [{ account: staff(HOST) }, { account: staff("invited.staff@kayaksa.com") }, { account: staff("colleague@kayaksa.com") }, { account: client("stranger@beta.example", "Beta LLC") },
    { link: { role: "host", email: HOST } }, { link: { role: "member", email: "invited.staff@kayaksa.com" } }, { link: { role: "guest", email: "invited.client@acme.example" } }, { link: { role: "guest" } }, {}];
  for (const c of CLASSES) for (const who of askers) assert.deepEqual(ask(c, who, { lobby: 1 }), ask(c, who, { lobby: 0 }));
});

test("only W forces a wait; D never waits; a host never waits", () => {
  const always = { lobbyOn: false, hostHere: true };
  assert.equal(A.holdsInLobby({ role: "guest", mustWait: true, removed: false, readmitted: false, locked: false, ...always }), true);
  assert.equal(A.holdsInLobby({ role: "member", mustWait: true, removed: false, readmitted: false, locked: false, ...always }), true);
  assert.equal(A.holdsInLobby({ role: "host", mustWait: true, removed: false, readmitted: false, locked: false, ...always }), false);
  assert.equal(A.holdsInLobby({ role: "member", mustWait: false, removed: false, readmitted: false, locked: true, lobbyOn: true, hostHere: false }), false);
  assert.equal(A.holdsInLobby({ role: "guest", mustWait: false, removed: false, readmitted: false, locked: true, ...always }), true);
  assert.equal(A.holdsInLobby({ role: "member", mustWait: false, removed: true, readmitted: true, locked: false, ...always }), true);
});

test("a breakout room takes its parent's class and its parent's people", () => {
  const parent = (access, extra = {}) => meeting(access, { id: "par-entx-xxx", ...extra });
  const room = { id: "bre-akou-txx", access: "open", host_email: "someone.else@kayaksa.com", invitees: JSON.stringify(["colleague@kayaksa.com"]), parent_id: "par-entx-xxx" };
  const at = (access, who, extra) => A.decideAccess(room, parent(access, extra), { host: KAYAK_HOST, ...who });
  is(at("private", { account: staff("colleague@kayaksa.com") }), "R", null, "the room's own (wider) class and list do not count");
  is(at("private", { account: staff("someone.else@kayaksa.com") }), "R", null, "…nor its own host");
  is(at("private", { account: staff(HOST) }), "D", "host", "the parent's host is the host");
  is(at("private", { account: staff("invited.staff@kayaksa.com") }), "L", "member", "the parent's invitees are invited");
  is(at("confidential", { link: { role: "guest" } }), "R", null, "a link is refused if the parent is Highly confidential");
  assert.equal(at("confidential", { link: { role: "guest" } }).access, "confidential");
  is(at("private", { link: { role: "guest", email: "invited.client@acme.example" } }), "W", "guest", "a personal link is checked against the parent's list");
  is(at("private", { link: { role: "guest", email: "invited.client@acme.example" } }, { invitees: "[]" }), "R", null, "…as it stands at the moment of asking");
  is(at("open", { account: client("stranger@beta.example", "Beta LLC") }), "L", "guest", "an open parent makes the room open");
});

test("administrators, super admins and support get nothing for being so", () => {
  // The decision takes no role at all. Whatever a caller attaches to the person, the answer is the same.
  const plain = staff("admin@kayaksa.com");
  const loaded = { ...plain, role: "superadmin", admin: true, superadmin: true, support: true, isAdmin: true };
  for (const c of CLASSES) {
    assert.deepEqual(ask(c, { account: loaded }), ask(c, { account: plain }), c);
    assert.deepEqual(ask(c, { account: loaded, admin: true, role: "superadmin" }), ask(c, { account: plain }), c);
  }
  is(ask("private", { account: loaded }), "R", null, "an administrator who is not invited does not join a private meeting");
  is(ask("confidential", { account: loaded }), "R", null, "…or a Highly confidential one");
  assert.equal(A.isParty(ask("open", { account: loaded })), false, "…and is not shown the record of an open meeting they could attend");
  assert.equal(A.isParty(ask("org", { account: loaded })), false, "…or of an organisation meeting");
  is(ask("private", { account: { ...loaded, email: "invited.staff@kayaksa.com" } }), "L", "member", "an administrator who is invited joins like anyone invited");
  for (const c of CLASSES) is(ask(c, { link: { role: "admin", email: "admin@kayaksa.com" } }), c === "confidential" ? "R" : "R", null, `a link with a made-up role opens nothing (${c})`);
});

test("who is shown a meeting's record in the staff portal: the host and invited people only", () => {
  assert.equal(A.isParty(ask("private", { account: staff(HOST) })), true);
  assert.equal(A.isParty(ask("private", { account: staff("invited.staff@kayaksa.com") })), true);
  assert.equal(A.isParty(ask("org", { account: staff("colleague@kayaksa.com") })), false);
  assert.equal(A.isParty(ask("open", { link: { role: "host", email: HOST } })), false, "a link is not a person");
  assert.equal(A.mayJoin(ask("org", { account: staff("colleague@kayaksa.com") })), true);
  assert.equal(A.mayJoin(ask("private", { account: staff("colleague@kayaksa.com") })), false);
});

test("the invitee list: read as it is stored, compared without case, and safe when it is damaged", () => {
  assert.deepEqual(A.inviteesOf({ invitees: '["A@X.example"," b@y.example "]' }), ["a@x.example", "b@y.example"]);
  assert.deepEqual(A.inviteesOf({ invitees: ["C@Z.example", 5, null] }), ["c@z.example"]);
  for (const bad of [null, undefined, "", "not json", "{}", '"a@x.example"', 7]) assert.deepEqual(A.inviteesOf({ invitees: bad }), []);
  is(ask("private", { account: client("Invited.Client@Acme.example", "Acme Ltd") }), "L", "guest", "case does not matter");
  is(ask("private", { account: client("invited.client@acme.example", "Acme Ltd") }, { invitees: "not json" }), "R", null, "a damaged list invites nobody");
  is(ask("private", { account: staff("") }, { host_email: "" }), "R", null, "an empty email never equals an empty host");
  is(ask("private", { link: { role: "member", email: "" } }, { host_email: "" }), "R", null, "…for a link too");
});
