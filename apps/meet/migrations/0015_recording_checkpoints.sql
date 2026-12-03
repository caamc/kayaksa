-- Recordings that survive the host's browser going away (December 2026 programme, O-02 and O-03).
--
-- Every couple of seconds the host's browser now uploads a checkpoint of the part it has not finished yet.
-- The checkpoints themselves are objects in storage (under rec-tail/), described by their own key and
-- metadata, so they need no table. What changes here is what a recording's row says once it is closed:
--   mime          the type the browser's recorder reported when the recording started
--   container     what the stored file really is, read from its first bytes: 'webm' or 'mp4'
--   ended_how     'stopped' (the host's page closed it) or 'server' (closed for a host who had gone)
--   complete      1 when everything the browser recorded is in the file, 0 when the end may be missing
--   tail_bytes    bytes at the end of the file that were built from checkpoints
--   checksum      SHA-256 over the SHA-256 of each stored part, in order, then "-" and the number of parts
--   note          what a person looking at a failed or shortened recording needs to know
--   finishing_at  set while one request is closing the recording, so two can't close it at once
-- Recordings made before this have none of these; they are read as before.
ALTER TABLE recordings ADD COLUMN mime TEXT;
ALTER TABLE recordings ADD COLUMN container TEXT;
ALTER TABLE recordings ADD COLUMN ended_how TEXT;
ALTER TABLE recordings ADD COLUMN complete INTEGER;
ALTER TABLE recordings ADD COLUMN tail_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE recordings ADD COLUMN checksum TEXT;
ALTER TABLE recordings ADD COLUMN note TEXT;
ALTER TABLE recordings ADD COLUMN finishing_at TEXT;
