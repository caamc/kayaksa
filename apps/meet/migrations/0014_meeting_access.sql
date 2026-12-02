-- Who may join a meeting (packages/core/src/meetaccess.ts):
--   open          anyone signed in, as an ordinary attendee; invitation links work as before
--   org           people of the host's organisation; guests on a link wait for the host
--   private       the host and the people invited; guests on a link wait for the host
--   confidential  the host and the people invited, signed in to their own accounts; no link opens it
-- Until now any Kayak employee could join any meeting. From here on a meeting is private unless its host
-- says otherwise, so every meeting already here becomes private, with two exceptions that were always
-- meant for an audience: town halls are for the organisation, webinars are open.
ALTER TABLE meetings ADD COLUMN access TEXT NOT NULL DEFAULT 'private';
UPDATE meetings SET access = 'org' WHERE kind = 'townhall';
UPDATE meetings SET access = 'open' WHERE kind = 'webinar';
