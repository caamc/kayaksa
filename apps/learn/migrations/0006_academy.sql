-- SpeakUpSafe Academy courses (SCORM packages played on learn.kayaksa.com).
-- academy_state: what the course player saves as the learner goes (SCORM suspend data), so they can carry on
--   from another browser or device.
-- academy_opens: when the learner first opened each module. A module cannot be marked finished sooner than its
--   video's length after it was opened.
-- exam_draws: each final-assessment attempt: the questions drawn and their answer order, kept so that the
--   attempt is marked against exactly what was shown. Every draw is an attempt; a learner has five.
CREATE TABLE academy_state (
  user_id TEXT NOT NULL, course_id TEXT NOT NULL, data TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, course_id)
);
CREATE TABLE academy_opens (
  user_id TEXT NOT NULL, course_id TEXT NOT NULL, lesson_id TEXT NOT NULL, opened_at TEXT NOT NULL,
  PRIMARY KEY (user_id, course_id, lesson_id)
);
CREATE TABLE exam_draws (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT NOT NULL, version TEXT NOT NULL, items TEXT NOT NULL,
  created_at TEXT NOT NULL, submitted_at TEXT, score INTEGER, passed INTEGER
);
CREATE INDEX exam_draws_user ON exam_draws(user_id, course_id);
-- Academy certificates also print the final-assessment score and the course code.
ALTER TABLE certificates ADD COLUMN score INTEGER;
