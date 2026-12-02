-- Sign-in throttling without lock-out (the rules are in packages/core/src/signin-policy.ts).
-- Until now ten wrong codes for an email paused sign-in for that email until the next day, for everyone,
-- so anyone who knew a client's email could lock them out. Wrong codes are now counted per kind of
-- browser, and a browser the client has signed in from before keeps working.
-- Nothing here holds a code, a token or an email's text: tokens are stored only as SHA-256 hashes.

-- Browsers a client has signed in from. The browser holds a random token in an HttpOnly cookie; id is its hash.
-- fails and last_fail are that browser's own wrong codes since its last right one.
CREATE TABLE signin_devices (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  last_fail INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX signin_devices_member ON signin_devices(member_id);

-- Counters that belong to one UTC day (day = days since 1970). Keys:
--   new:<email>        wrong codes from browsers that are not known devices of that account
--   enrol:<member id>  wrong codes while setting up an authenticator from an invitation
--   mail:<email>       sign-in links emailed for that account
--   mailfrom:<address> sign-in links asked for from that network address
-- A row whose day is not today counts as zero; the staff portal's nightly housekeeping removes it.
CREATE TABLE signin_throttle (
  key TEXT PRIMARY KEY,
  day INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL DEFAULT 0
);

-- "Email me a link for this browser". id is the hash of the token in the emailed link; browser is the hash
-- of a token held in an HttpOnly cookie by the browser that asked, so the link works nowhere else.
-- Opening it (used_at) signs nobody in: it gives that browser a few tries at the authenticator code
-- (fails counts the wrong ones) until grant_until.
CREATE TABLE signin_recovery (
  id TEXT PRIMARY KEY,
  browser TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  grant_until TEXT,
  fails INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX signin_recovery_browser ON signin_recovery(browser);
CREATE INDEX signin_recovery_email ON signin_recovery(email);
