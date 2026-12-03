# Meet database migrations

How Meet's database changes are applied, what migration 0012 does, whether it can be undone, what to do
if a migration goes wrong, and how to rehearse a restore.

**Everything measured here is PASS – SIMULATED.** The rehearsal ran on a developer machine: local SQLite
driven through wrangler 4.150.0, with made-up data from `scripts/seed-synthetic.mjs`. It was not
Cloudflare's D1 and it was not production's data. Nothing in this document has been run against
production, and the restore rehearsal on staging has not been carried out yet.

Run it again at any time: `npm run rehearse:migrations` (add `-- --quick` to leave out the large data
set). The report is written to `tests/migration/out/report.json`.

## The migrations, one line each

| File | What it does |
|---|---|
| `0001_init.sql` | Meetings, attendance, transcript, minutes, recordings, feedback, the audit log, rate limits and the firewall's tables. |
| `0002_translation.sql` | Adds the English version and the spoken language to each caption line. |
| `0003_workspace.sql` | Accounts, sessions, conversations and their members, messages, tasks, files, integrations, Q&A. |
| `0004_todos.sql` | Personal to-dos and deliverables. |
| `0005_kayakers.sql` | The list of Kayakers whiteboards and games. |
| `0006_notes.sql` | Adds how sure the speech model was, and the breakout room, to each caption line. |
| `0007_calendar.sql` | Calendar connections (tokens stored encrypted) and which calendar event belongs to which meeting. |
| `0008_usage.sql` | The monthly Realtime usage meters and their alerts. |
| `0009_people_activity_calls.sql` | Profiles and status on accounts; the activity feed; Meet Calls; cast codes. |
| `0010_more_games.sql` | Rebuilds the Kayakers table to allow seven more games (copy, drop, rename). |
| `0011_channels_plus.sql` | Pinned messages, saved messages, per-conversation notification level, a "last changed" time on messages. |
| `0012_qc_fixes.sql` | See below. |
| `0013_signin_throttle.sql` | Three new tables for sign-in throttling without lock-out: the browsers a client has signed in from (`signin_devices`), counters that belong to one day (`signin_throttle`), and emailed links that give one browser a few tries at the code (`signin_recovery`), with their indexes. Tokens are stored only as hashes. Adds only; no existing table is touched. |
| `0014_meeting_access.sql` | Adds one column to `meetings`: `access`, who may join (open, org, private or confidential). Every meeting already there is set to private, then town halls to org and webinars to open. Nothing else is touched. Harmless to leave if the code is rolled back: the earlier code does not use the column. |
| `0015_recording_checkpoints.sql` | Adds eight columns to `recordings`: the recorder's reported type, what the stored file is (WebM or MP4), how the recording ended, whether all of it is there, how many bytes came from checkpoints, a checksum, a note, and a marker held while it is being closed. All empty or defaulted for existing rows; nothing else is touched. Harmless to leave if the code is rolled back. |
| `0016_caption_segments.sql` | Adds to each caption line the identity of the piece of speech it came from (`seg`) and the piece's number (`seq`), a rule that a meeting's transcript holds one line for a piece, and an index for reading a transcript by when lines were spoken. Adds only: existing lines are not touched and stay outside the rule. Harmless to leave if the code is rolled back. |

Migrations after 0012 are added by other pieces of work. Each one needs a line here, and the rehearsal
applies and checks every file it finds in `apps/meet/migrations`.

## What 0012 changes

| # | Statement | Kind | Can it be undone? |
|---|---|---|---|
| 1 | Adds `recordings.last_part_at` (empty) | new column | Harmless to leave. Old code ignores it. |
| 2 | Sets `messages.touched_at` to the edit time where a message was edited and has no later "last changed" time | data fix | No need: nothing is lost, and the column is only used to find changed messages. |
| 3 | Adds the index `msg_touched` | new index | Harmless to leave. |
| 4 | Clears `messages.edited_at` on messages that have reactions and are not deleted | **data change** | **Not exactly.** Before 0012 a reaction also set the edit time, so the two cannot be told apart. A message that really was edited and also has reactions loses its "(edited)" mark. The page already hid the mark on such messages, so nobody sees a difference. Only a restore brings the old values back. |
| 5 | Adds the index `activity_unread` | new index | Harmless to leave. |
| 6 | Adds the indexes `meetings_status`, `members_invite`, `calls_room` | new indexes | Harmless to leave. |
| 7 | Marks every call's room as kind `call` | **data change** | Yes, by hand: before 0012 every call room was kind `meeting` (checked in the code as it was before the fix). |
| 8 | Closes the rooms of calls that are over: `cancelled` if nobody answered, `ended` otherwise; sets the end time to the creation time if there was none | **data change** | **Not exactly.** They were all `scheduled`; the status could be put back, but an end time that was filled in cannot be told from a real one afterwards. |
| 9 | Stores Filipino as `tl` instead of `fil` | **data change** | **Not exactly.** Afterwards a person who chose `fil` cannot be told from one who chose `tl`. Both mean the same language in the product. |

So 0012 is **not reversible by a "down" migration**, and one is not provided. Rolling back the
application code does not roll back the data. The two ways back are a **forward repair** (below) and, in
the worst case, a **restore** of the whole database to the moment before the migration.

0012 drops nothing and renames nothing.

## How a migration is applied, and what happens when one fails

Two different things, kept apart.

**On this machine (what was observed).** `wrangler d1 migrations apply --local` sends one migration
file, together with the note that records it as applied, to the local database as a single batch. The
batch is all-or-nothing. In the rehearsal a copy of 0012 with a deliberate error half-way through was
refused, and afterwards the database was identical to before: same rows, same tables and indexes, and
0012 not recorded. The corrected file then applied with no clean-up.

**On Cloudflare (what the documentation says; not observed).** Cloudflare's wrangler reference says of
`d1 migrations apply`: "If applying a migration results in an error, this migration will be rolled
back, and the previous successful migration will remain applied", and "After applying, a backup will be
captured" (https://developers.cloudflare.com/d1/wrangler-commands/, read 3 December 2026). The limits
page says a query, and so a whole migration sent in one request, must finish within 30 seconds
(https://developers.cloudflare.com/d1/platform/limits/, updated 30 November 2026). I have not seen a
migration fail on a real D1 database. Treat "rolled back cleanly" on production as documented, not
proven, until it has been watched on staging.

Two consequences:

- **Several migrations are not one unit.** If three are waiting and the second fails, the first stays
  applied and the third is not tried. The deploy workflow stops there, before publishing the new code.
  The old code then runs on a database that is one migration ahead. This is safe only while migrations
  are additive, which is the rule for this repository.
- **A migration can be left half-done only outside the tool**: someone running part of the file by hand,
  or a tool that does not use a transaction. Then running the migration again does not help: it stops
  at the first thing that already exists ("duplicate column name"). The forward repair is the answer.

## What the rehearsal found

Run on 3 December 2026 with wrangler 4.150.0 and local SQLite. 95 checks, all **PASS – SIMULATED**, none
failed.

| Scenario | What was done | Checks |
|---|---|---:|
| empty | Every migration, in one go, on a new database. And a database stopped at 0011 with no data, then taken on to 0012. | 4 |
| representative | 0001 to 0011, then 5,382 synthetic rows (60 people, 60 conversations, 2,500 messages, 210 meetings of which 60 are call rooms, 37 recordings), then 0012. Then the Meet worker started on the result. | 30 |
| interrupted | A 0012 that fails half-way; and a 0012 left half-done by hand, then repaired. 706 rows. | 40 |
| large | 0001 to 0011, then 430,809 synthetic rows (1,000 people, 200,000 messages, 20,000 meetings of which 8,000 are call rooms, 2,771 recordings), then 0012. | 21 |

There is no migration after 0012 in the folder on this branch, so "0012 and every later migration"
was 0012 alone. When later ones are merged, the same command applies and checks them.

**Nothing lost and nothing else touched.** Row counts were identical in all 32 tables before and after.
A SHA-256 over every column that 0012 does not own was identical in every table, row for row.

**Each backfill was right, row by row**, checked against a separate statement of the rule rather than
the migration's own SQL:

| | representative | large |
|---|---:|---:|
| Messages given a "last changed" time | 750 | 60,000 |
| Edited marks cleared (reacted-to messages) | 375 | 30,000 |
| Edited marks kept (really edited, or deleted, or reactions since removed) | 625 | 50,000 |
| Call rooms now kind `call` | 60 | 8,000 |
| of those, closed as cancelled / as ended / left as they were | 30 / 5 / 25 | 4,001 / 667 / 3,332 |
| Other meetings, untouched | 150 | 12,000 |
| Accounts changed from `fil` to `tl` | 6 | 124 |
| Recordings; of those still in mid-upload, state kept | 37; 15 | 2,771; 1,103 |

A recording in mid-upload keeps its state and gets an empty `last_part_at`. The worker then falls back
to the time the recording started, which is what it did before.

**Indexes.** All five exist, on the right table, with the right condition, and SQLite's planner chooses
each one for the kind of query it was added for (`msg_touched` for "what changed since", `activity_unread`
for the unread count, `meetings_status`, `members_invite`, `calls_room`).

**The database is sound.** SQLite's integrity check reported `ok` (structure, NOT NULL and CHECK
rules, indexes). The schema declares no foreign keys, so references were checked by hand: no message,
conversation member, recording, call, call party or attendance row points at something that is not
there. One account per email and one direct message per pair still hold. Every migration is recorded
once, in order.

**The application works on the migrated database.** The Meet worker started and answered: a guest's
signed link to a meeting that existed before; an existing member signing in by single sign-on; their
workspace (5 conversations); the messages in one (41); the live-update check finding changed messages
through the new index (84); the meetings list, with no call room in it (16 meetings); their call
history (2); the usage meters.

**How long 0012 took.** On the large data set the command took 3.9 seconds by the clock. Running the
same command again with nothing to do took 2.6 seconds, so about 1.2 seconds was the migration itself:
two updates over 200,000 messages, five new indexes and three updates over 20,000 meetings. On the
representative set, about 0.6 seconds. This was a two-processor test machine with a local file. It says that
0012 is light work, far from Cloudflare's 30-second limit at many times Kayak's size today. It does not
say how long it takes on Cloudflare.

**When it stops half-way.**

- A copy of 0012 with a statement that breaks the "one account per email" rule, placed after the message
  changes, was refused. Afterwards every row of every table, and the list of tables and indexes, was
  identical to before, and 0012 was not recorded. The real 0012 then applied and passed every check.
- With the first four statements of 0012 run by hand, the tool refused to apply 0012:
  "duplicate column name: last_part_at". The forward repair below (11 of the 12 statements, then the
  record) finished it. Every check then passed, including the row-by-row backfill checks, which shows
  that running the first update twice does no harm.

## The forward-repair plan

Use this if 0012 is found half-applied, or applied with a fault in its data. It finishes or corrects
the migration without dropping anything. On production it needs the owner's explicit approval before it
is run, because it writes to the production database.

1. **Stop and look. Change nothing yet.** Note the time. Read which migrations are recorded:
   `SELECT name FROM d1_migrations ORDER BY id`. Read what exists: the columns of `recordings`, and the
   index names in `sqlite_master`.
2. **Take the statements of 0012 in order** and for each one:
   - `ALTER TABLE … ADD COLUMN`: skip it if the column is already there.
   - `CREATE INDEX name`: run it as `CREATE INDEX IF NOT EXISTS name`.
   - the `UPDATE` statements: run them as they are. Each one gives the same result however many times
     it runs, and they are safe in the file's order (the "last changed" time is filled before the edit
     mark is cleared).
3. **Record the migration**, only when every statement above has succeeded:
   `INSERT INTO d1_migrations (name) VALUES ('0012_qc_fixes.sql')`.
4. **Run the checks** in the next section.
5. Run the migration tool again. It must report nothing left to apply for 0012.

The rehearsal does exactly this on a database where the first four statements of 0012 had been run by
hand, and then runs every check.

For later migrations the same plan works only if they are written the same way: additive, and with
data fixes that can safely be run twice. Say so in the migration's own comment.

### Checks after 0012 (read-only)

Each should give the answer shown. Run them straight after the migration, before people use the site
(the last one stops being zero once someone edits a message that has reactions).

| Query | Expected |
|---|---|
| `SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1` | the newest migration file |
| `SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('msg_touched','activity_unread','meetings_status','members_invite','calls_room')` | 5 |
| `SELECT COUNT(*) FROM members WHERE lang = 'fil'` | 0 |
| `SELECT COUNT(*) FROM meetings WHERE id IN (SELECT room FROM calls) AND kind != 'call'` | 0 |
| `SELECT COUNT(*) FROM meetings WHERE status = 'scheduled' AND id IN (SELECT room FROM calls WHERE state IN ('missed','declined','cancelled','ended'))` | 0 |
| `SELECT COUNT(*) FROM messages WHERE edited_at IS NOT NULL AND (touched_at IS NULL OR touched_at < edited_at)` | 0 |
| `SELECT COUNT(*) FROM messages WHERE deleted = 0 AND edited_at IS NOT NULL AND reactions IS NOT NULL AND reactions NOT IN ('', '{}')` | 0 |

Compare the row count of every table with the count taken before the migration. 0012 adds and removes
no rows.

## Old code and new code around the migration

The deploy workflow applies migrations first and publishes the worker afterwards. So for a short time
the **old** worker runs on the **new** database. By reading the code (not by a test):

- The old worker does not know `last_part_at` and never reads or writes it. Fine.
- The old worker still sets the edit time when someone reacts. A few messages get the mark back until
  the new worker is live. Harmless, and the page hides it.
- The old worker still creates call rooms as kind `meeting`. Calls started in that gap show in the
  meetings list until they end. Harmless; it is the fault 0012 was written to fix.

The other way round, the **new** worker on the **old** database, would fail when it writes
`last_part_at`. The workflow's order prevents that. Do not publish Meet without its migrations.

Anyone in a meeting when the worker is published should reload the page. Publish when no meeting is
running.

## Before 0012 goes to production

1. Run the staging checks in `docs/staging.md`. Staging takes the same migrations through the same tool.
2. Carry out the restore rehearsal below, on staging, and write the result into this file.
3. Choose a time when no meeting is running.
4. **Write down the time, in UTC, just before the deploy.** That is the restore point.
5. Note the row count of each table.
6. Run the production deploy (the owner, by hand). The workflow applies 0012, then publishes.
7. Run the read-only checks above.
8. If the migration fails: the documentation says it is rolled back. Confirm with the first check
   (0012 not recorded) and the second (no new index). Do not run anything by hand. Find the cause first.

Reading or writing production's database from a command line needs production credentials, which are
used only for operations the owner has explicitly approved.

## The restore rehearsal (staging only)

Cloudflare D1 keeps a history of every database, called Time Travel: any minute of the last 30 days on
the Workers Paid plan, 7 days on the free plan. A restore **overwrites the database in place**. There is
no way to restore into a new copy. Restoring also returns a restore point for the moment before, so a
restore can itself be undone. Up to 10 restores in 10 minutes per database. It costs nothing extra.
(https://developers.cloudflare.com/d1/reference/time-travel/, updated 20 November 2026;
https://developers.cloudflare.com/d1/platform/limits/, updated 30 November 2026.)

Because a restore overwrites, it is rehearsed on the **staging** database and never on production. The
workflow **Staging restore rehearsal** (`.github/workflows/staging-restore.yml`) can only name the two
staging databases.

Steps:

1. Staging is published and holds synthetic data (Deploy staging, synthetic data `representative`).
2. Write down the time in UTC. Call it T.
3. Wait two minutes. Then make changes you will recognise: send a message in staging Meet, schedule a
   meeting, add a to-do.
4. GitHub, Actions, **Staging restore rehearsal**. Type `restore staging`, choose
   `kayaksa-meet-staging`, enter T (like `2026-12-05T09:30:00Z`). Run, and approve if asked.
5. The summary shows how long the restore took, the row counts before and after, and the restore point
   from just before the restore.
6. Check by eye on staging: the message, the meeting and the to-do from step 3 are gone; everything from
   before T is there; you can still sign in (you may be signed out, because sessions are rows too).
7. Optional: run the workflow again with the "restore point just before" as the moment. The changes
   from step 3 should come back. That proves a mistaken restore can be undone.
8. Record below: the date, who ran it, the seconds taken, and whether steps 6 and 7 passed.

| Date | Run by | Database | Restore took | Changes after T gone | Data before T intact | Undo worked |
|---|---|---|---|---|---|---|
| not yet carried out | | | | | | |

### What a restore does not bring back

- **Files.** Recordings, shared files and photos are in R2 storage, which has no Time Travel. After a
  database restore, a recording made after T still has its file but no row; a file deleted after T has a
  row but no file.
- **Live meeting rooms.** Their state lives in Durable Objects, not in the database.
- **Anything written after T.** That is the data lost. Choose T as late as is safe.

### Recovery objectives (to be confirmed by the rehearsal)

- **How much data can be lost (RPO):** by Cloudflare's description, a database can go back to any
  minute in the retention period, so the loss is whatever was written between the chosen minute and the
  fault. Not yet confirmed on staging.
- **How long recovery takes (RTO):** the restore time measured in step 5, plus the time to decide, plus
  a deploy if the code must go back too. Not yet measured.
- **How far back:** 30 days on the paid plan, 7 on the free plan. The repository's notes say the account
  was on the free plan on 13 November 2026. If that is still so, production can go back 7 days at most,
  and anything that assumes a longer period (for example a 35-day backup promise) is not met.

### Restoring production, if it ever comes to that

It is destructive: everything written after the chosen minute is lost for every user. It needs the
owner's separate, explicit approval at the time, with the minute named. There is no workflow for it on
purpose. Before asking: try the forward repair; confirm the fault cannot be fixed in place; choose the
minute; tell users; stop new writes if possible by publishing a maintenance notice. After it: run the
checks above, and reconcile files against rows.

## What has not been tested

- 0012, or any migration, on Cloudflare's D1. **NOT TESTED**: no Cloudflare access. Needs staging.
- A failing migration on Cloudflare's D1 (is it really rolled back?). **NOT TESTED.** Can be tried safely
  on staging with a deliberately broken extra migration on a throwaway branch.
- 0012 on production's real data. **NOT TESTED**, and not possible from here. The synthetic data covers
  every case the migration's statements name, but real data can hold surprises (for example a
  `reactions` value in an unexpected shape).
- A restore. **NOT TESTED.** Needs staging; the steps are above.
- The old worker on the new database. Reasoned from the code, **NOT TESTED**.
- How long 0012 takes on Cloudflare. The local timing is only a rough guide.
