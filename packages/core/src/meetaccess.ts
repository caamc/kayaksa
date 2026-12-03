// Who may join a Meet by Kayak meeting. One decision, used by meet.kayaksa.com (joining, the live
// connection, everything a meeting leaves behind) and by the staff portal (links, lists, recordings).
//
// A meeting has one of four classes:
//   open          anyone signed in may come as an ordinary attendee; links work as before
//   org           people of the host's organisation come straight in; guests on a link wait for the host
//   private       the host and the people invited, nobody else; guests on a link wait for the host
//   confidential  the host and the people invited, each signed in to their own account; no link opens it
//
// "Invited" means, at the moment of asking: the email is on the meeting's invitee list, or the account is
// a member of the conversation the meeting belongs to. A breakout room takes its parent's class and people.
//
// Nothing here knows about administrators, super admins or support: no role in the staff portal or in
// Meet adds anything to what this function answers. That is deliberate.
import type { MeetRole } from "./meettoken";

export type MeetAccess = "open" | "org" | "private" | "confidential";
export const ACCESS: readonly MeetAccess[] = ["open", "org", "private", "confidential"];
export const ACCESS_LABEL: Record<MeetAccess, string> = { open: "Open", org: "Organisation", private: "Private", confidential: "Highly confidential" };
export const isAccess = (v: unknown): v is MeetAccess => typeof v === "string" && (ACCESS as readonly string[]).includes(v);
/** The class of a stored meeting. Anything unreadable counts as private, never as something wider. */
export const accessOf = (v: unknown): MeetAccess => (isAccess(v) ? v : "private");
/** The class a new meeting gets when its host does not choose one. */
export const defaultAccess = (kind: unknown): MeetAccess => (kind === "townhall" ? "org" : kind === "webinar" ? "open" : "private");

/** D joins directly · L the meeting's waiting-room switch decides · W waits for the host whatever the switch says · R refused */
export type Outcome = "D" | "L" | "W" | "R";
export type Reason =
  | "host" | "invited" | "open" | "same_org"                                   // an account
  | "host_link" | "host_link_account" | "member_link" | "guest_link"           // a signed link
  | "not_invited" | "link_not_invited" | "link_refused" | "no_credentials";    // refusals
export interface Decision { outcome: Outcome; role: MeetRole | null; reason: Reason; via: "account" | "link" | null; access: MeetAccess }

/** The columns of a meeting this decision reads. */
export interface AccessMeeting { access?: unknown; host_email?: string | null; invitees?: unknown; channel_id?: string | null; parent_id?: string | null }
/** A person as their organisation is known: Kayak staff, or a client with the organisation typed at their invitation. */
export interface Person { email: string; kind: "employee" | "client"; org?: string | null }
export interface Asker {
  /** The account signed in, if any. */
  account?: Person | null;
  /** That account is a member of the meeting's conversation now. */
  inConversation?: boolean;
  /** A signed link for this meeting whose signature and expiry were checked, if any. */
  link?: { role: MeetRole; email?: string | null; inConversation?: boolean } | null;
  /** What is known of the host's account (needed only for "same organisation"). */
  host?: { kind: "employee" | "client"; org?: string | null } | null;
}

const lower = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
/** The invitee list of a meeting row (stored as JSON), lower-cased. */
export function inviteesOf(m: AccessMeeting | null | undefined): string[] {
  let list: unknown = m?.invitees;
  if (typeof list === "string") { try { list = JSON.parse(list); } catch { list = []; } }
  return Array.isArray(list) ? list.map(lower).filter(Boolean) : [];
}
/**
 * The organisation someone belongs to, as a key to compare. Kayak staff are one organisation whatever
 * their org text says. A client belongs to the organisation typed at their invitation; a client with none
 * belongs to no known organisation and so is never "the same organisation" as anybody.
 */
export function orgKey(p: { kind?: string | null; org?: string | null } | null | undefined): string | null {
  if (!p) return null;
  if (p.kind === "employee") return "kayak";
  const o = String(p.org || "").trim().replace(/\s+/g, " ").toLowerCase();
  return p.kind === "client" && o ? "client:" + o : null;
}
export const sameOrg = (a: Parameters<typeof orgKey>[0], b: Parameters<typeof orgKey>[0]) => { const x = orgKey(a); return !!x && x === orgKey(b); };

const RANK: Record<Outcome, number> = { R: 0, W: 1, L: 2, D: 3 };
const ROLE_RANK: Record<string, number> = { guest: 0, member: 1, host: 2 };
const refuse = (reason: Reason, via: Decision["via"], access: MeetAccess): Decision => ({ outcome: "R", role: null, reason, via, access });

/** What a signed-in account may do, by its own standing (rows 1 to 4 of the policy). */
function byAccount(eff: AccessMeeting, access: MeetAccess, who: Asker): Decision | null {
  const a = who.account;
  if (!a || !lower(a.email)) return null;
  const email = lower(a.email);
  const allow = (outcome: Outcome, role: MeetRole, reason: Reason): Decision => ({ outcome, role, reason, via: "account", access });
  if (email === lower(eff.host_email)) return allow("D", "host", "host");
  // Invited people come in their usual role: Kayak staff as members, clients as guests of the meeting.
  if (inviteesOf(eff).includes(email) || who.inConversation === true) return allow("L", a.kind === "employee" ? "member" : "guest", "invited");
  if (access === "open") return allow("L", "guest", "open");
  if (access === "org" && sameOrg(a, who.host)) return allow("D", "member", "same_org");
  return refuse("not_invited", "account", access);
}

/** What a signed link opens (rows 5 to 8). A link is whatever its bearer holds, so it opens less than an account. */
function byLink(eff: AccessMeeting, access: MeetAccess, who: Asker): Decision | null {
  const l = who.link;
  if (!l) return null;
  const email = lower(l.email);
  const allow = (outcome: Outcome, role: MeetRole, reason: Reason): Decision => ({ outcome, role, reason, via: "link", access });
  if (access === "confidential") {
    // No link opens a Highly confidential meeting. A host link is honoured only beside a session of the
    // very account it was issued to, which is then the person, not the link.
    if (l.role === "host" && email && email === lower(who.account?.email)) return allow("D", "host", "host_link_account");
    return refuse("link_refused", "link", access);
  }
  if (l.role === "host") return allow("D", "host", "host_link");
  if (l.role === "member") {
    if (access !== "private") return allow("D", "member", "member_link");
    const stillIn = !!email && (email === lower(eff.host_email) || inviteesOf(eff).includes(email) || l.inConversation === true);
    return stillIn ? allow("D", "member", "member_link") : refuse("link_not_invited", "link", access);
  }
  if (l.role !== "guest") return refuse("link_refused", "link", access);
  if (access === "open") return allow("L", "guest", "guest_link");
  // A personal invitation to a private meeting works only while its email is still on the invitee list.
  if (access === "private" && email && !inviteesOf(eff).includes(email)) return refuse("link_not_invited", "link", access);
  return allow("W", "guest", "guest_link");
}

/**
 * May this person join, and how? `meeting` is the meeting's row, `parent` its parent's row when it is a
 * breakout room (the parent's class and people are then the ones that count), `who` what is known about
 * the asker: their account, a signed link, or both. When both are given, the better of the two answers
 * stands, because either would have been enough alone.
 */
export function decideAccess(meeting: AccessMeeting, parent: AccessMeeting | null | undefined, who: Asker): Decision {
  const eff = parent || meeting;
  const access = accessOf(eff.access);
  const a = byAccount(eff, access, who), l = byLink(eff, access, who);
  if (!a && !l) return refuse("no_credentials", null, access);
  if (!a) return l!;
  if (!l) return a;
  const better = (x: Decision, y: Decision) => RANK[x.outcome] - RANK[y.outcome] || ROLE_RANK[x.role || "guest"] - ROLE_RANK[y.role || "guest"];
  // On a tie the account stands: it is a verified person, and it carries their name.
  return better(l, a) > 0 ? l : a;
}

export const mayJoin = (d: Decision) => d.outcome !== "R";
/**
 * Does someone arriving at the meeting room wait for the host? `mustWait` is outcome W, carried to the
 * room by the server; the rest is the room's own state. Someone the host removed always waits; someone
 * already admitted (a dropped connection coming back on its rejoin ticket) never waits again.
 */
export function holdsInLobby(p: { role: MeetRole; mustWait: boolean; removed: boolean; readmitted: boolean; lobbyOn: boolean; locked: boolean; hostHere: boolean }): boolean {
  if (p.removed) return true;
  if (p.readmitted) return false;
  if (p.mustWait && p.role !== "host") return true;
  return p.role === "guest" && (p.lobbyOn || p.locked || !p.hostHere);
}
/** The host, or someone invited: the only people the staff portal shows a meeting's record to. */
export const isParty = (d: Decision) => d.via === "account" && (d.reason === "host" || d.reason === "invited");

// ---------------------------------------------------------------- the facts, read the same way by both apps
/** Reads what the decision needs about a meeting and an asker from the Meet database. */
export async function accessFacts(db: D1Database, meeting: AccessMeeting, who: { email?: string | null; memberId?: string | null; linkEmail?: string | null }):
  Promise<{ parent: AccessMeeting | null; inConversation: boolean; linkInConversation: boolean; host: Asker["host"] }> {
  const parent = meeting.parent_id ? await db.prepare("SELECT * FROM meetings WHERE id = ?").bind(meeting.parent_id).first<AccessMeeting>() : null;
  const eff = parent || meeting;
  const inChannel = async (email: string, memberId?: string | null) => {
    if (!eff.channel_id || (!email && !memberId)) return false;
    const row = memberId
      ? await db.prepare("SELECT 1 FROM channel_members WHERE channel_id = ? AND member_id = ?").bind(eff.channel_id, memberId).first()
      : await db.prepare("SELECT 1 FROM channel_members cm JOIN members mb ON mb.id = cm.member_id WHERE cm.channel_id = ? AND mb.email = ? AND mb.status = 'active'").bind(eff.channel_id, email).first();
    return !!row;
  };
  const email = lower(who.email), linkEmail = lower(who.linkEmail);
  const inConversation = await inChannel(email, who.memberId);
  const linkInConversation = linkEmail ? (linkEmail === email ? inConversation : await inChannel(linkEmail)) : false;
  return { parent, inConversation, linkInConversation, host: accessOf(eff.access) === "org" ? await hostOf(db, eff.host_email) : null };
}
/** The host's account. A host with no Meet account can only have made the meeting in the staff portal, so is Kayak staff. */
export async function hostOf(db: D1Database, hostEmail: unknown): Promise<NonNullable<Asker["host"]>> {
  const h = await db.prepare("SELECT kind, org FROM members WHERE email = ?").bind(lower(hostEmail)).first<{ kind: "employee" | "client"; org: string | null }>();
  return h ? { kind: h.kind, org: h.org } : { kind: "employee", org: null };
}
