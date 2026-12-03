export interface Env {
  DB: D1Database;
  ROOMS: DurableObjectNamespace;
  SPACES: DurableObjectNamespace;
  REC: R2Bucket;
  AI?: Ai;
  ASSETS: Fetcher;
  MEET_SIGNING_KEY?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  // Where email is handed over. Not set in production (Resend's own address is used); the test runner
  // points it at a local stand-in so the real sending code can be exercised.
  MAIL_API_URL?: string;
  // Town halls on Cloudflare Realtime (SFU). Set by the "Set up Cloudflare Realtime" workflow.
  CF_REALTIME_APP_ID?: string;
  CF_REALTIME_APP_SECRET?: string;
  // Day of the month Cloudflare bills on (1-28), for the monthly usage limits in usage.ts.
  USAGE_CYCLE_DAY?: string;
  // Two-way calendar sync. From GitHub secrets; see docs/meet-calendar-and-signing.md.
  MS_CLIENT_ID?: string;
  MS_CLIENT_SECRET?: string;
  MS_TENANT?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Set only on a staging copy (wrangler.staging.jsonc); production runs on the defaults. See packages/core/src/site.ts.
  ENVIRONMENT?: string; // "staging": ribbon on every page, nothing indexed, no email without MAIL_ONLY_TO
  MEET_URL?: string; // this site's own address, for the links it writes
  INTERNAL_URL?: string; // the staff portal that signs Kayak staff in
  MAIL_ONLY_TO?: string; // the only addresses and @domains email may go to (packages/core/src/mail.ts)
  USAGE_SHARE_PERCENT?: string; // this copy's share of the monthly Realtime limits (src/usage.ts)
}
