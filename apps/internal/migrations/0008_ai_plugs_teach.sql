-- AI connections (Settings > AI connections) and teaching items (Train Kayak AI). Additive only.

-- A provider key pasted by a SuperAdmin. `sealed` is AES-GCM under a key derived from AUTH_ENCRYPTION_KEY;
-- the key itself is never stored in the clear. `last4` is what the page may show.
CREATE TABLE IF NOT EXISTS ai_plugs (
  kind TEXT PRIMARY KEY, sealed TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
  last4 TEXT NOT NULL DEFAULT '', set_at TEXT NOT NULL, set_by TEXT NOT NULL DEFAULT ''
);
-- Which plug and model serve one AI use. No row means "as deployed".
CREATE TABLE IF NOT EXISTS ai_routes (use_id TEXT PRIMARY KEY, plug TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', set_at TEXT NOT NULL, set_by TEXT NOT NULL DEFAULT '');
-- When each AI use last worked, last failed, last fell back to the deployed set-up, and its last test.
CREATE TABLE IF NOT EXISTS ai_use_status (
  use_id TEXT PRIMARY KEY, ok_at TEXT, ok_via TEXT, err_at TEXT, err TEXT, fell_at TEXT, fell_why TEXT,
  test_at TEXT, test_ok INTEGER, test_msg TEXT
);
-- Which deployed keys a site holds (yes or no, never the key). Same shape as on the other sites.
CREATE TABLE IF NOT EXISTS ai_site_report (site TEXT PRIMARY KEY, at TEXT NOT NULL, report TEXT NOT NULL);

-- Teaching items: question-and-answer pairs, corrections and reference notes written by staff.
-- Nothing is used until an administrator approves it. `flagged` marks an item the personal-data check warned about.
CREATE TABLE IF NOT EXISTS ai_teach (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('qa','correction','note')),
  topic TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('visitors','staff','both')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired')),
  question TEXT NOT NULL, answer TEXT NOT NULL, original TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'written',
  flagged INTEGER NOT NULL DEFAULT 0,
  author TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  approved_by TEXT, approved_at TEXT, retired_by TEXT, retired_at TEXT,
  uses INTEGER NOT NULL DEFAULT 0, last_used TEXT
);
CREATE INDEX IF NOT EXISTS ai_teach_status ON ai_teach(status, audience);
