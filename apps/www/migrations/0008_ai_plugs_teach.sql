-- The website's copy of the AI connections and of the teaching items approved for visitors.
-- Both are written only by the staff portal (internal.kayaksa.com), through its binding to this database.
-- Additive only. Without these rows the website behaves exactly as it does from its deployment secrets.

-- Provider keys, sealed (AES-GCM) under a key derived from KAY_VOICE_KEY, the secret this site already
-- shares with the staff portal. Never stored in the clear.
CREATE TABLE IF NOT EXISTS ai_plugs (kind TEXT PRIMARY KEY, sealed TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', set_at TEXT NOT NULL);
-- Which plug and model serve one AI use on this site. No row means "as deployed".
CREATE TABLE IF NOT EXISTS ai_routes (use_id TEXT PRIMARY KEY, plug TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', set_at TEXT NOT NULL);
-- When each AI use last worked, last failed and last fell back to the deployed set-up. Read by the staff portal.
CREATE TABLE IF NOT EXISTS ai_use_status (
  use_id TEXT PRIMARY KEY, ok_at TEXT, ok_via TEXT, err_at TEXT, err TEXT, fell_at TEXT, fell_why TEXT,
  test_at TEXT, test_ok INTEGER, test_msg TEXT
);
-- Which deployed keys this site holds (yes or no, never the key), so the staff portal can show it.
CREATE TABLE IF NOT EXISTS ai_site_report (site TEXT PRIMARY KEY, at TEXT NOT NULL, report TEXT NOT NULL);

-- Teaching items approved for website visitors. Items for staff only never reach this database.
-- When an item is retired or no longer for visitors, its text is blanked here and only the use count stays.
CREATE TABLE IF NOT EXISTS kay_teach (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, topic TEXT NOT NULL DEFAULT '', question TEXT NOT NULL, answer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved', updated_at TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, last_used TEXT
);
CREATE INDEX IF NOT EXISTS kay_teach_status ON kay_teach(status);
