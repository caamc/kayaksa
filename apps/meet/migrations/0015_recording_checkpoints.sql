-- Recordings that survive the host's browser going away (December 2026 programme, O-02 and O-03).

-- Checkpoints: every couple of seconds the host's browser uploads the bytes of the part it has not finished
-- yet, as one small object in storage per row here. When that part arrives whole, its rows go. When the
-- recording is closed without the browser's last part, the server builds the end of the file from them.
--   part  the part of the upload the bytes belong to (1, 2, 3 …)     pos  where they start inside that part
--   len   how many bytes                                              sha256  of exactly those bytes
CREATE TABLE recording_checkpoints (
  recording_id TEXT NOT NULL,
  part INTEGER NOT NULL,
  pos INTEGER NOT NULL,
  len INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (recording_id, part, pos)
);

-- What a recording's row now says about how it ended and what the file is.
--   mime          the type the browser's recorder reported when the recording started
--   container     what the stored file really is, read from its first bytes: 'webm' or 'mp4'
--   ended_how     'stopped' (the host's page closed it) or 'server' (closed for a host who had gone)
--   complete      1 when everything the browser recorded is in the file, 0 when the end may be missing
--   tail_bytes    bytes at the end of the file that came from checkpoints, not from the browser's last part
--   checksum      SHA-256 over the SHA-256 of each stored part, in order, then "-" and the number of parts
--   note          anything a person looking at a failed or shortened recording needs to know
--   finishing_at  set while one request is closing the recording, so two can't close it at once
ALTER TABLE recordings ADD COLUMN mime TEXT;
ALTER TABLE recordings ADD COLUMN container TEXT;
ALTER TABLE recordings ADD COLUMN ended_how TEXT;
ALTER TABLE recordings ADD COLUMN complete INTEGER;
ALTER TABLE recordings ADD COLUMN tail_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE recordings ADD COLUMN checksum TEXT;
ALTER TABLE recordings ADD COLUMN note TEXT;
ALTER TABLE recordings ADD COLUMN finishing_at TEXT;
