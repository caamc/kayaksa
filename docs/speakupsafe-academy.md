# SpeakUpSafe Academy on Kayak Learn

Five SpeakUpSafe Academy courses are sold and taken on learn.kayaksa.com. They are co-branded **SpeakUpSafe Academy
with Kayak Learn**, and each pass earns a certificate of completion signed by Anuj Matushankar Choudhary, Founder,
SpeakUpSafe, with a QR code that opens the certificate's page at `learn.kayaksa.com/verify/<ID>`, and a digital badge.

| Code | Course | Modules | Minutes | Kayak Learn id |
|---|---|---|---|---|
| SUS-L101 | Speak Up Culture: Ethics & Compliance | 3 | 75 | `sus-speak-up-culture` |
| SUS-L201 | Learn SpeakUpSafe: Reporter Module | 2 | 50 | `sus-reporter` |
| SUS-L301 | Learn SpeakUpSafe: Investigator Module | 3 | 75 | `sus-investigator` |
| SUS-L401 | Learn SpeakUpSafe: Administrator Module | 4 | 95 | `sus-administrator` |
| KAYAK-G101 | Kayak's Gifts, Hospitality and Tips: Acceptable Practices at Site | 3 | 70 | `kayak-gifts-hospitality-tips` |

They are also a learning path, *SpeakUpSafe Academy: the complete programme*. Prices are Kayak Learn's standard
(₹15,000 list, ₹10,000 offer, plus GST, 12 months' access) until the owner sets others.

## How a course works

Each course is a SCORM 1.2 package built by SpeakUpSafe Academy (the same package SpeakUpSafe's SafeLearn uses). On
Kayak Learn it plays in a frame on the course page (`#/course/<id>/play`), which gives it its SCORM connection:

- **Modules.** Each module is a video that cannot be skipped forward, a quiz round of 3 questions (2 to pass, 2 tries,
  then back to the video), a reading, a second round and a game. The player tells Kayak Learn when a module is
  opened and when it is finished. The server refuses a module finished sooner than its video runs after it was
  opened (`academy.minSeconds` in the catalogue: the video's length plus 20 seconds).
- **Progress** (SCORM suspend data) is saved on the server, so a learner carries on from any browser.
- **Final assessment** is held on the server, not in the package. It opens when every module is finished. Each
  attempt draws 10 questions from the package's 100-question bank, spread across the modules and favouring
  questions the learner has not seen, with the answer order shuffled; the draw is stored and the attempt is marked
  against it. An attempt counts when it is drawn (reloading resumes it for three hours; after that it counts as
  used). 70% passes; 5 attempts. The result says which questions were right or wrong, not the right options.
- **Certificate.** On a pass, with every module finished and the email confirmed, a certificate `SUA-XXXX-XXXX` is
  issued, printing the passing score. The PDF is drawn by `packages/learnkit/src/certificate-academy.ts`.

The question banks are never in this repository: they are read from the packages in the private bucket.

## Publishing the packages

The packages live in the private R2 bucket **`kayaksa-learn-academy`**, one object per course, named
`<CODE>.zip` (for example `SUS-L101.zip`). Files are read straight out of the zip; nothing is unpacked. The Deploy
workflow creates the bucket when it publishes learn.

From a computer with this repository and the five zips:

```
npm ci
npx wrangler login                                  # or set CLOUDFLARE_API_TOKEN with R2 edit rights
node scripts/academy-upload.mjs --check <folder with the zips>
node scripts/academy-upload.mjs <folder with the zips>
```

The script checks every zip first (SCORM 1.2 manifest at the root, a known course code, 100 questions, the right
number of modules, every video present and stored uncompressed) and uploads nothing if any fails. A replaced
package takes effect within a minute. Until a course's package is uploaded, its course page says it is being
prepared, and nothing can be bought that cannot be played: enrolment still works, so publish packages before
announcing a course.

## Checking a certificate

`/verify/<ID>` answers for Kayak Learn certificates (`KSA-…`), Academy certificates (`SUA-…`, co-branded, with the
score and signatory) and **SpeakUpSafe SafeLearn certificates**: a 20-character check code (`ABCDE-FGHIJ-KLMNO-PQRST`)
is looked up with SpeakUpSafe's own public check (`SPEAKUPSAFE_CHECK_API`; with `?env=test`,
`SPEAKUPSAFE_TEST_CHECK_API`, labelled as a test certificate). Nothing about SafeLearn certificates is stored here.

## Resetting a learner's attempts

After five failed attempts the assessment locks. To give a learner another set after a review (D1 console,
database `kayaksa-learn`):

```sql
-- See them first.
SELECT id, created_at, submitted_at, score, passed FROM exam_draws WHERE user_id = '<user id>' AND course_id = '<course id>';
-- Keep the record: move the old attempts out of the count rather than deleting them.
UPDATE exam_draws SET course_id = course_id || ':reset:' || date('now') WHERE user_id = '<user id>' AND course_id = '<course id>';
```

## Changing a course

The courses are built in the SpeakUpSafe repository (SpeakUpSafe Academy). After a change there, rebuild the
packages, regenerate `packages/learnkit/content/catalog_academy.py` with the Academy's catalogue tool if titles,
modules or timings changed, run `python3 packages/learnkit/content/build.py`, and upload the new zips.
