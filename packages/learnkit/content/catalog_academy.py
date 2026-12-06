# SpeakUpSafe Academy courses on Kayak Learn. Generated from the Academy's course builds: do not edit by hand.
# Each course plays from its SCORM package (kept in the private bucket kayaksa-learn-academy as "<code>.zip");
# its final assessment is drawn from the package's 100-question bank and marked on the server.
# See docs/speakupsafe-academy.md.
from catalog_part1 import TOPICS, PATHS, COURSES

TOPICS.append({"id": "academy", "name": "SpeakUpSafe Academy", "color": "#0155D6",
               "blurb": "Speak-up culture and the SpeakUpSafe platform, co-certified by SpeakUpSafe Academy and Kayak Learn."})
PATHS.append({"id": "speakupsafe-academy", "title": "SpeakUpSafe Academy: the complete programme", "topic": "academy", "color": "#0155D6", "audience": "public",
              "summary": "Build a speak-up culture, then learn SpeakUpSafe as a reporter, an investigator and an administrator, with gifts and hospitality practice at site.",
              "courses": ["sus-speak-up-culture", "sus-reporter", "sus-investigator", "sus-administrator", "kayak-gifts-hospitality-tips"]})
COURSES.extend([
 {
  "id": "sus-speak-up-culture",
  "title": "Speak Up Culture: Ethics & Compliance",
  "summary": "Why speaking up matters, what to raise and how, and how people who speak up are protected. Three short videos, three readings, three games and a final exam.",
  "topic": "academy",
  "level": "Foundation",
  "minutes": 75,
  "audience": "public",
  "outcomes": [
   "Explain what a speak up culture is and why silence is costly",
   "Recognise the kinds of concern you can raise, and that a reasonable belief is enough",
   "Choose the right way to raise a concern: named, confidential or anonymous",
   "Recognise retaliation and know what to do about it",
   "Know what happens after a report, and how managers should respond"
  ],
  "lessons": [
   {
    "id": "m1",
    "title": "Why speaking up matters",
    "minutes": 22,
    "body": "What a speak up culture is, what silence costs, and the rules that back it.\n\nThis module plays in the SpeakUpSafe Academy course player: a 4-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 6 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m2",
    "title": "What to raise and how to raise it",
    "minutes": 21,
    "body": "The kinds of concern, the reasonable-belief test, the channels, and how to make a useful report.\n\nThis module plays in the SpeakUpSafe Academy course player: a 4-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 6 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m3",
    "title": "Protection, retaliation and what happens next",
    "minutes": 22,
    "body": "How people who speak up are protected, what happens to a report, and how managers should respond.\n\nThis module plays in the SpeakUpSafe Academy course player: a 4-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   }
  ],
  "quiz": {
   "pass": 70,
   "questions": []
  },
  "academy": {
   "code": "SUS-L101",
   "version": "1.0",
   "partner": "SpeakUpSafe Academy",
   "examSize": 10,
   "examPass": 70,
   "examAttempts": 5,
   "minSeconds": [
    257,
    233,
    231
   ],
   "badge": "SUS-L101"
  }
 },
 {
  "id": "sus-reporter",
  "title": "Learn SpeakUpSafe: Reporter Module",
  "summary": "How to make a report on SpeakUpSafe by web, WhatsApp, email or phone, how to stay anonymous, and how to follow up safely with your report key and passcode.",
  "topic": "academy",
  "level": "Foundation",
  "minutes": 50,
  "audience": "public",
  "outcomes": [
   "Choose the right way into the speak-up line: web, WhatsApp, email or phone",
   "Make a report on the web portal in six steps",
   "Choose how much of your identity to share, and set a safe passcode",
   "Follow up with your report key: read questions, reply and add information",
   "Know what to do if you are locked out, lose your key, or face retaliation"
  ],
  "lessons": [
   {
    "id": "m1",
    "title": "Making a report",
    "minutes": 21,
    "body": "The four ways in, the six steps on the web portal, anonymity, your passcode and your report key.\n\nThis module plays in the SpeakUpSafe Academy course player: a 5-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m2",
    "title": "Following up on your report",
    "minutes": 19,
    "body": "Signing back in, the passcode rules, messages with the case team, outcomes, reviews and protection.\n\nThis module plays in the SpeakUpSafe Academy course player: a 4-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 6 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   }
  ],
  "quiz": {
   "pass": 70,
   "questions": []
  },
  "academy": {
   "code": "SUS-L201",
   "version": "1.0",
   "partner": "SpeakUpSafe Academy",
   "examSize": 10,
   "examPass": 70,
   "examAttempts": 5,
   "minSeconds": [
    323,
    275
   ],
   "badge": "SUS-L201"
  }
 },
 {
  "id": "sus-investigator",
  "title": "Learn SpeakUpSafe: Investigator Module",
  "summary": "How to triage a report, run a fair and well-recorded investigation in the case workspace, and reach findings, actions and closure that stand up to review.",
  "topic": "academy",
  "level": "Intermediate",
  "minutes": 75,
  "audience": "public",
  "outcomes": [
   "Work the triage queue: risk first, conflict checks, accept, or close as not a report with a second person",
   "Protect the reporter and plan the investigation before gathering evidence",
   "Preserve evidence, run interviews and message the reporter without exposing anyone",
   "Record findings per allegation, assign corrective actions and pass the closing gate",
   "Keep the clocks, the audit trail and the reporter's protection in view throughout"
  ],
  "lessons": [
   {
    "id": "m1",
    "title": "Triage: from report to case",
    "minutes": 21,
    "body": "Signing in, the triage queue, what the rules say, conflicts, urgent routes and the first decision.\n\nThis module plays in the SpeakUpSafe Academy course player: a 4-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m2",
    "title": "Running the investigation",
    "minutes": 23,
    "body": "The seven stages, protecting and planning, evidence and legal hold, interviews and talking to the reporter.\n\nThis module plays in the SpeakUpSafe Academy course player: a 4-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 8 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m3",
    "title": "Findings, actions and closure",
    "minutes": 21,
    "body": "Findings per allegation, the case report, corrective actions, the closing gate, feedback and protection after closure.\n\nThis module plays in the SpeakUpSafe Academy course player: a 4-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   }
  ],
  "quiz": {
   "pass": 70,
   "questions": []
  },
  "academy": {
   "code": "SUS-L301",
   "version": "1.0",
   "partner": "SpeakUpSafe Academy",
   "examSize": 10,
   "examPass": 70,
   "examAttempts": 5,
   "minSeconds": [
    237,
    249,
    262
   ],
   "badge": "SUS-L301"
  }
 },
 {
  "id": "sus-administrator",
  "title": "Learn SpeakUpSafe: Administrator Module",
  "summary": "How to set up and run SpeakUpSafe for your company: channels and branding, people and access, workflows, clocks, AI and data, SafeLearn, culture and board reporting.",
  "topic": "academy",
  "level": "Intermediate",
  "minutes": 95,
  "audience": "public",
  "outcomes": [
   "Set up the company, its reporting channels, branding, languages and categories",
   "Prove every channel works with SafeProof test runs",
   "Give people the right roles and access, and keep sensitive cases restricted",
   "Configure workflows, clocks, the closing gate, AI assistance and data retention safely",
   "Run SafeLearn, declarations and culture surveys, and report to the board"
  ],
  "lessons": [
   {
    "id": "m1",
    "title": "Setting up your company and channels",
    "minutes": 22,
    "body": "The Settings map, channels and branding, languages, categories and locations, and channel readiness.\n\nThis module plays in the SpeakUpSafe Academy course player: a 3-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m2",
    "title": "People, roles and access",
    "minutes": 20,
    "body": "Users and the six roles, access groups, sign-in and sessions, conflicts, protection officers and outside people.\n\nThis module plays in the SpeakUpSafe Academy course player: a 3-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 6 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m3",
    "title": "Workflows, clocks, AI and data",
    "minutes": 21,
    "body": "Routing and playbooks, clocks and SLAs, the closing gate, AI assistance, retention, file safety and the audit log.\n\nThis module plays in the SpeakUpSafe Academy course player: a 3-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m4",
    "title": "SafeLearn, culture and reporting",
    "minutes": 22,
    "body": "Running SafeLearn courses and campaigns, declarations, culture surveys, dashboards and board packs.\n\nThis module plays in the SpeakUpSafe Academy course player: a 3-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   }
  ],
  "quiz": {
   "pass": 70,
   "questions": []
  },
  "academy": {
   "code": "SUS-L401",
   "version": "1.0",
   "partner": "SpeakUpSafe Academy",
   "examSize": 10,
   "examPass": 70,
   "examAttempts": 5,
   "minSeconds": [
    224,
    209,
    200,
    206
   ],
   "badge": "SUS-L401"
  }
 },
 {
  "id": "kayak-gifts-hospitality-tips",
  "title": "Kayak's Gifts, Hospitality and Tips: Acceptable Practices at Site",
  "summary": "What you may accept, give and pay when you work at a client's or vendor's site: Kayak's limits for gifts, hospitality and tips, why facilitation payments are never allowed, and how to declare and speak up.",
  "topic": "academy",
  "level": "Foundation",
  "minutes": 70,
  "audience": "public",
  "outcomes": [
   "Explain why gifts, hospitality and tips carry special risk for an advisory firm working at clients' sites",
   "Apply Kayak's limits: accept and declare, get approval first, or decline",
   "Give and receive hospitality within the ₹3,000-a-head limit and the rules on travel",
   "Tip only for genuine service, within 10% capped at ₹500, and never pay a facilitation payment",
   "Declare gifts on SpeakUpSafe, decline politely, and speak up about red flags"
  ],
  "lessons": [
   {
    "id": "m1",
    "title": "Why it matters: principles and the law",
    "minutes": 21,
    "body": "Independence and trust at a client's site, what counts as a gift, hospitality or tip, and what the law says.\n\nThis module plays in the SpeakUpSafe Academy course player: a 4-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m2",
    "title": "Gifts and hospitality at site",
    "minutes": 20,
    "body": "Kayak's limits for gifts and meals, festive gifts, client-paid travel, giving gifts, declining politely and declaring.\n\nThis module plays in the SpeakUpSafe Academy course player: a 3-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 7 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   },
   {
    "id": "m3",
    "title": "Tips, facilitation payments and red flags",
    "minutes": 19,
    "body": "When a tip is acceptable, why facilitation payments are never allowed, what to do under duress, and the red flags to report.\n\nThis module plays in the SpeakUpSafe Academy course player: a 3-minute video that cannot be skipped forward, a quiz round of 3 questions, a reading of about 6 minutes, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video."
   }
  ],
  "quiz": {
   "pass": 70,
   "questions": []
  },
  "academy": {
   "code": "KAYAK-G101",
   "version": "1.0",
   "partner": "SpeakUpSafe Academy",
   "examSize": 10,
   "examPass": 70,
   "examAttempts": 5,
   "minSeconds": [
    241,
    216,
    223
   ],
   "badge": "KAYAK-G101"
  }
 }
])
