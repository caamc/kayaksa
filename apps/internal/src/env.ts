import type { Context } from "hono";
import type { AiEnv } from "../../../packages/core/src/ai";
import type { MailEnv } from "../../../packages/core/src/mail";
import type { SessionConfig } from "../../../packages/core/src/session";

export interface Env extends AiEnv, MailEnv {
  DB: D1Database;
  LEARN_DB?: D1Database;
  WWW_DB?: D1Database; // www.kayaksa.com content, enquiries and statistics // learn.kayaksa.com, for public certificate verification and learner statistics
  BRAND: R2Bucket;
  MEET_DB?: D1Database; // Kayak Meet meetings, transcripts and feedback
  MEET_REC?: R2Bucket; // Kayak Meet recordings
  CAREERS?: R2Bucket; // résumés from the careers page on www (private)
  KAY_VOICE?: R2Bucket; // what Kay heard on www (sealed), reviewed under Website > Voice recordings
  KAY_VOICE_KEY?: string; // shared with www; opens those recordings
  VAULT?: R2Bucket; // Document Drive: encrypted identity, KYC, KYB and KYV documents
  MEET_SIGNING_KEY?: string;
  GRAPHIQ_SIGNING_KEY?: string; // single sign-on to Kayak GraphIQ (shared with graphiq.kayaksa.com)
  TOOLBAR_TOKEN?: string; // KSA Office Toolbar Assistant access token, shown to staff to paste into the add-in
  AI?: Ai;
  ASSETS: Fetcher;
  AUTH_ENCRYPTION_KEY: string;
  PII_ENCRYPTION_KEY?: string; // seals sensitive fields in the People Masters
  GOOGLE_CLIENT_ID?: string; // Google sign-in for the Document Drive's shared drive (kayak-internal project)
  GOOGLE_CLIENT_SECRET?: string;
  BOOTSTRAP_TOKEN?: string;
  SUPERADMIN_EMAILS: string; // comma-separated
  SITE_URL: string; // https://internal.kayaksa.com
  LEARN_URL?: string;
  AI_DAILY_MESSAGE_LIMIT?: string;
  // Set only on a staging copy (wrangler.staging.jsonc); production runs on the defaults. See packages/core/src/site.ts.
  ENVIRONMENT?: string; // "staging": ribbon on every page, no email without MAIL_ONLY_TO
  MEET_URL?: string; // where Meet lives, for invitation links and the single sign-on hand-off
  INTERNAL_URL?: string; // this portal's address as security alert emails link to it
  MAIL_ONLY_TO?: string; // the only addresses and @domains email may go to (packages/core/src/mail.ts)
}

export type Role = "superadmin" | "admin" | "editor" | "employee";

export interface User {
  id: string;
  email: string;
  name: string;
  title: string;
  phone: string;
  role: Role;
  status: "invited" | "active" | "disabled";
  totp_enabled: number;
}

export type Ctx = Context<{ Bindings: Env; Variables: { user: User } }>;

export const SESSION: SessionConfig = { cookie: "__Host-ksa_sid", fullTtlHours: 12, idleMinutes: 60, preTtlMinutes: 10 };

const RANK: Record<Role, number> = { employee: 1, editor: 2, admin: 3, superadmin: 4 };
export const atLeast = (u: User, r: Role) => RANK[u.role] >= RANK[r];

export function superadmins(env: Env): string[] {
  return (env.SUPERADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export const uid = () => crypto.randomUUID();
