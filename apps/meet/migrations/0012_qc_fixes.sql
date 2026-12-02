-- Fixes from the December 2026 quality review.

-- Recordings: when the last part arrived, so a recording whose host has gone can be closed and kept.
ALTER TABLE recordings ADD COLUMN last_part_at TEXT;

-- Live updates: one "last changed" time per message, moved by edits, deletions, reactions and pins, with
-- an index. Checking for changes then reads only what changed, not every message in a person's conversations.
UPDATE messages SET touched_at = edited_at WHERE edited_at IS NOT NULL AND (touched_at IS NULL OR touched_at < edited_at);
CREATE INDEX msg_touched ON messages(touched_at) WHERE touched_at IS NOT NULL;
-- Until now a reaction also set edited_at, and the page hid "(edited)" on any message with reactions. From now
-- on edited_at means edited. Messages that carry reactions lose the mark here, which is what they showed already.
UPDATE messages SET edited_at = NULL WHERE deleted = 0 AND edited_at IS NOT NULL AND reactions IS NOT NULL AND reactions NOT IN ('', '{}');

-- Unread notifications are counted on every check; index just the unread ones.
CREATE INDEX activity_unread ON activity(member_id, id) WHERE read = 0;

-- Meetings lists, invitation links and call rooms.
CREATE INDEX meetings_status ON meetings(status, starts_at);
CREATE INDEX members_invite ON members(invite_hash) WHERE invite_hash IS NOT NULL;
CREATE INDEX calls_room ON calls(room);

-- Meet Calls are not meetings to schedule or list: their rooms get their own kind, and the rooms of calls
-- that are over are closed (nobody answered: cancelled; finished without anyone left in the room: ended).
UPDATE meetings SET kind = 'call' WHERE id IN (SELECT room FROM calls);
UPDATE meetings SET status = 'cancelled', ended_at = COALESCE(ended_at, created_at) WHERE status = 'scheduled' AND id IN (SELECT room FROM calls WHERE state IN ('missed', 'declined', 'cancelled'));
UPDATE meetings SET status = 'ended', ended_at = COALESCE(ended_at, created_at) WHERE status = 'scheduled' AND id IN (SELECT room FROM calls WHERE state = 'ended');

-- One language list for the whole product: Filipino is stored under its standard code.
UPDATE members SET lang = 'tl' WHERE lang = 'fil';
