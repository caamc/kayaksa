-- A piece of speech is written to the transcript once (O-06).
--
-- seg  the identity of the piece of speech a line came from: a short fingerprint of the speaker and the
--      run of captions on their page, then the piece's number in that run. It holds no name or address.
--      The same piece transcribed again (a retry) or handed in again (a replay) has the same identity, and
--      the index below lets only one such line into a meeting's transcript, whatever the meeting room
--      remembers. Lines written before this change have none, and are left as they are.
-- seq  the piece's number in the speaker's run of captions (1, 2, 3 …).
--
-- From now on `at` holds when a line was spoken (it used to be when the line arrived), so reading a
-- transcript by `at` gives the spoken order. For lines already stored the two are the same.
ALTER TABLE transcript ADD COLUMN seg TEXT;
ALTER TABLE transcript ADD COLUMN seq INTEGER;
CREATE UNIQUE INDEX transcript_seg ON transcript(meeting_id, seg) WHERE seg IS NOT NULL;
CREATE INDEX transcript_spoken ON transcript(meeting_id, at, id);
