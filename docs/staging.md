# Staging for Meet by Kayak

Staging is a second copy of Meet by Kayak and of the staff portal, for trying a release before real
people get it. It has its own workers, its own databases, its own storage and its own keys. It holds
made-up data only.

**Status on 3 December 2026: prepared, not created.** Everything below has been written and rehearsed
on a developer machine with stand-ins for Cloudflare. Nothing has been run against Cloudflare, because
the session that prepared it had no Cloudflare access. The first real run is the owner's, by hand.

## The rule

> ALL DEPLOYMENTS MUST ALWAYS BE MANUAL. NO AUTOMATIC DEPLOYMENTS UNDER ANY CIRCUMSTANCES.

A staging deployment is a deployment. Staging is published only by the workflow **Deploy staging**
(`.github/workflows/deploy-staging.yml`), and that workflow has one trigger: a person pressing "Run
workflow". Merging, pushing, opening a pull request or a timer never publishes anything. A guard checks
this on every run and stops the run if another trigger has been added.

## What staging is made of

| What | Staging | Production (never touched from staging) |
|---|---|---|
| Meet worker | `kayaksa-meet-staging` | `kayaksa-meet` |
| Staff portal worker | `kayaksa-internal-staging` | `kayaksa-internal` |
| Meet database | `kayaksa-meet-staging` | `kayaksa-meet` |
| Staff portal database | `kayaksa-internal-staging` | `kayaksa-internal` |
| Recordings and files | bucket `kayaksa-meet-staging` | bucket `kayaksa-meet` |
| Brand library | bucket `kayaksa-brand-staging` (empty) | bucket `kayaksa-brand` |
| Meeting rooms and Kayakers spaces (Durable Objects) | belong to `kayaksa-meet-staging` | belong to `kayaksa-meet` |
| Address | `https://kayaksa-meet-staging.<account>.workers.dev` and `https://kayaksa-internal-staging.<account>.workers.dev` | meet.kayaksa.com, internal.kayaksa.com |
| Settings files | `apps/meet/wrangler.staging.jsonc`, `apps/internal/wrangler.staging.jsonc` | `apps/*/wrangler.jsonc`, unchanged |

Durable Objects belong to the worker that declares them. The staging worker declares its own and names
no other worker, so staging's meeting rooms are separate by construction: there is nothing to configure
and no way for staging to reach a production room.

`<account>` is the Cloudflare account's workers.dev name. The workflow hides it in its public log. You
see the full addresses in the Cloudflare dashboard, under Workers & Pages, on each staging worker.

### How staging differs from production, on purpose

- **A red ribbon, "Staging: test data only", on every page** of Meet and the staff portal.
- **Closed to search engines**: every answer carries `noindex`, and `robots.txt` refuses all crawlers.
- **Links stay on staging.** Invitation links, calendar files, the sign-in hand-off between Meet and the
  staff portal and the links in emails all use the staging addresses.
- **No email unless you allow it**, and then only to addresses you approve (see "Email").
- **No scheduled jobs.** Production's staff portal runs jobs every 15 minutes that watch the live sites
  and write to people. Staging runs none. One side effect: staging's old sessions and stale "live"
  meetings are not tidied automatically.
- **Only what Meet needs** in the staff portal. Learn, the website tools, the document vault, careers and
  voice recordings are not connected on staging; those pages say so.
- **5% of the monthly Realtime limits** for the relay and town halls (see "What staging can cost").
- **Test files are deleted after 14 days**; an unfinished upload after 1 day.
- **Everything charged by use starts switched off**: Kayak AI, town-hall media, the TURN relay, email.
- **No calendar sync.** Outlook and Google sign-in need their own app registrations for the staging
  address. None exist, so the calendar buttons say "unavailable" on staging.
- **No desktop installers.** The download page's files live in production's bucket.

## Before the first run

### 1. Choose how staging's Cloudflare access is kept apart (owner's decision)

Both options use the same workflow. The workflow reads two repository secrets and no others:
`CLOUDFLARE_STAGING_API_TOKEN` and `CLOUDFLARE_STAGING_ACCOUNT_ID`.

**Option A: the same Cloudflare account as production.** No new account and no new plan. The two
secrets hold the existing account's id and a token for it.

- What keeps staging apart: the names (everything ends in `-staging`) and the guard, which refuses
  anything else. The token itself could touch production.
- What Cloudflare lets a token be limited to, as read on 3 December 2026:
  - to particular **accounts** and particular **zones** (domains):
    "resource rules within the policy to specify which resources the permissions apply to, such as
    specific accounts or zones"
    (https://developers.cloudflare.com/fundamentals/api/get-started/create-token/, updated 6 Nov 2026);
  - by **expiry date** and by **the network addresses that may use it**
    (https://developers.cloudflare.com/fundamentals/api/how-to/restrict-tokens/, updated 20 Apr 2026);
  - the permissions for Workers scripts, D1, R2, Workers AI and Realtime are **account-wide**
    (https://developers.cloudflare.com/fundamentals/api/reference/permissions/). Neither page describes a
    way to limit a token to one worker or one database;
  - R2 has its own storage tokens that can be limited to chosen **buckets** for reading and writing
    files, but those cannot create buckets or publish workers
    (https://developers.cloudflare.com/r2/api/tokens/, updated 1 Oct 2026). The workflow does not use them.
- So, in Option A, make a **separate token for staging** rather than reusing production's. Give it only:
  Workers Scripts: Edit, D1: Edit, Workers R2 Storage: Edit, for this one account, and **no zone at
  all**. Add Cloudflare Realtime: Edit only if you will use the relay or town-hall switches, and Workers
  AI: Read only if you will use the Kayak AI switch. Set an expiry date. With no zone permission the
  staging token cannot change DNS or the routes of kayaksa.com, which production's token can.
- **The limit you must know about.** The repository's own notes (`docs/scale-on-cloudflare.md`, 13
  November 2026) say the account is on Cloudflare's **free** Workers plan. On that plan the daily
  allowances are for the whole account: 100,000 worker requests, 100,000 database row writes, 100,000
  Durable Object requests and 10,000 Workers AI units a day
  (https://developers.cloudflare.com/workers/platform/pricing/, updated 18 Nov 2026;
  https://developers.cloudflare.com/workers/platform/limits/, updated 25 Nov 2026). Staging on the same
  account spends from the **same** allowance as production. When the request allowance is used up,
  Cloudflare answers with an error until midnight UTC, for production too. An open Meet tab asks the
  server for news every 4 seconds, about 900 requests an hour. So on the free plan: a handful of people
  for an hour is fine; a full test day or any load test on staging is not. This session could not check
  which plan the account is on today.

**Option B: a separate Cloudflare account for staging.** The two secrets hold that account's id and
a token made in it.

- What keeps staging apart: everything. The staging token cannot see production at all, and staging
  has its own daily allowances, so it cannot use up production's.
- What it needs: a new Cloudflare account. On the free plan there is no monthly charge, but staging
  then has the free plan's limits (500 MB per database, 7 days of Time Travel, the daily allowances). To
  match a paid production account it needs its own Workers Paid plan, US$5 a month (same pricing page).
  R2 storage has to be switched on in the new account; as far as I know that asks for a payment card
  even within the free allowance (not confirmed from the pages read). Opening an account, and any plan
  on it, is a new commitment: **it needs the owner's separate approval**.
- The new account needs a workers.dev name: open Workers & Pages once in its dashboard to choose one.

Either way, the guard and the `-staging` names stay in force.

### 2. Put the two secrets in a GitHub environment called `staging`

The workflow's job runs in the GitHub environment `staging`. Create it (repository Settings,
Environments, New environment, name `staging`) and:

1. Add the two secrets there, as **environment secrets**.
2. Under "Deployment branches and tags", allow **`main` only**.
3. Under "Required reviewers", add the owner.

Then every staging run waits for the owner to approve it, and a copy of the workflow on another branch
cannot read the secrets. This matters because the `main` branch is not protected today: without the
environment rules, anyone who can push a branch could run an edited copy of the workflow with the
staging token. If you skip this step the workflow still works with plain repository secrets, with that
weakness.

Never paste a token into a chat, an issue or a file. Tokens go only into GitHub secrets.

### 3. Decide who may press the button

Anyone with write access to the repository can start a manual workflow. The environment's required
reviewer is what makes it the owner's decision each time.

## Publishing staging

GitHub lists a hand-run workflow only once its file is on the `main` branch, so this change has to be
merged before the button exists. Merging publishes nothing.

1. GitHub, Actions, **Deploy staging**, Run workflow, branch `main`.
2. Type `staging` in the confirmation box.
3. Apps: `meet+internal`. The first run must publish both, so they can share a signing key.
4. Leave every METERED switch off. Leave synthetic data at `none`, or choose `small`.
5. Run. If the environment has a required reviewer, approve the run.

What the run does, in order:

1. Checks it was started by hand and that the word was typed.
2. **Guard 1**: the workflow file itself reads only the two staging secrets and starts only by hand;
   every name it will use ends in `-staging`.
3. Installs, builds, checks types and runs the unit tests.
4. Checks the token and reads the account's workers.dev name (hidden in the log).
5. Creates the two staging databases if they are not there.
6. **Guard 2**: fills in the settings and checks them: only `-staging` names, no production address
   anywhere, no scheduled job, no unknown setting, and each database id belongs to the staging database
   it is named for.
7. Creates the two staging buckets if needed and sets the 14-day expiry.
8. Notes the time (the restore point), then applies the database migrations to staging.
9. Publishes the staff portal, then Meet.
10. Makes the keys staging needs and sends them straight to Cloudflare: a signing key shared by the two
    workers, and the portal's two encryption keys. They are never shown and are different from
    production's.
11. Switches each metered service on or off to match the switches.
12. Loads synthetic data, if asked and not already there.
13. Checks that both sites answer, show the ribbon, refuse search engines, and that Meet hands staff to
    the staging portal. Reports whether first-run set-up is open or closed.

The summary of the run says what was created. It never shows an address, a key, a code or a link.

## The first staff account

Staff reach Meet through the staff portal: password and authenticator there, then single sign-on. So
the first thing staging needs is one staff account on the staging portal.

The portal's first-run set-up page (`/setup`) creates a SuperAdmin. It is safe on a public address:

- It works only with a set-up token, and the workflow **never creates one**. Until you place a token,
  the page answers "First-run set-up is switched off".
- It works only for the address in `SUPERADMIN_EMAILS`, which on staging is the made-up
  `staging-admin@example.com`.
- A wrong token is refused, recorded as a security event, and limited to six tries an hour per network
  address.
- Once the account is active, the token cannot be used for it again.

So the first visitor cannot claim SuperAdmin. To make the account:

1. Cloudflare dashboard, Workers & Pages, `kayaksa-internal-staging`, Settings, Variables and Secrets,
   Add. Type: **Secret**. Name: `BOOTSTRAP_TOKEN`. Value: a long random string from a password manager,
   at least 24 characters. Do not reuse production's. Do not write it anywhere else.
2. Open the staging portal address and add `/setup`. Enter `staging-admin@example.com`, the token, a
   name such as "Staging Admin", and a new password. Set up the authenticator app and keep the
   recovery codes.
3. **Delete the `BOOTSTRAP_TOKEN` secret** in the dashboard straight away. The next workflow run
   reports "First-run set-up is closed"; if you forget, it warns that set-up is open.
4. In the portal, invite the other test staff from Admin. Use made-up addresses at `example.com`. With
   email off, the portal shows each invitation link for you to copy.

No sign-in link, token or code ever passes through GitHub.

### Signing in on staging

- **Staff**: open staging Meet, "Continue with Kayak Internal". It goes to the staging portal and comes
  back. A production account does not work on staging, and a staging ticket is refused by production
  (different signing keys).
- **Clients**: a staff member adds a made-up client to a conversation in staging Meet; with email off
  Meet shows the invitation link to copy. The client sets up an authenticator and signs in.
- **Guests**: the signed guest link from a staging meeting.
- **The desktop app** can be pointed at staging through its `server` and `sso` policy settings. Not tried.

## Synthetic data

`scripts/seed-synthetic.mjs` writes SQL for made-up people, conversations, messages, meetings, calls
and recording rows. Every person is "Sample Staff 0001" or "Sample Client 0001" at `example.com`, a
domain reserved for examples that can never receive mail. There is no real name or address in it, and
no sign-in secret: nobody in the synthetic data can sign in. Recording rows have no file behind them;
to test playback, make a real recording on staging.

| Size | Rows | Use |
|---|---:|---|
| small | 706 | a quick look |
| representative | 5,382 | a believable workspace: 60 people, 60 conversations, 2,500 messages, 210 meetings |
| large | 430,809 | **local migration rehearsal only** |

The workflow offers `small` and `representative` only. `large` is left out on purpose: on the free plan
its 430,000 rows would use several days of the whole account's database-write allowance, production's
included. The workflow loads the data once and skips it if synthetic people are already there.

Never load real data into staging. If a production fault can only be reproduced with real data, that
needs the owner's separate decision and a sanitised extract; nothing here does it.

## Email

Staging cannot write to real people by accident:

- The workflow reads no email key, so a fresh staging has none and sends nothing. Where the app would
  send an invitation, it shows the link to copy instead.
- The app itself refuses: on staging, mail is sent only to addresses listed in `MAIL_ONLY_TO` (full
  addresses and `@domain` entries, separated by commas). With no list, a staging worker sends nothing
  even if it has a key. If any recipient of a mail is outside the list, the whole mail is held back and
  the sender is told it was not sent.

To run the one check that needs a real email:

1. In the Cloudflare dashboard, on **each** staging worker that should send, add two secrets by hand:
   `RESEND_API_KEY` (preferably a separate key made for staging in Resend) and `MAIL_ONLY_TO` (your own
   test address or addresses).
2. Run Deploy staging with **Real email** on.
3. Run it again with the switch off when you are done: the workflow then removes both secrets.

Staging mail comes from "Kayak STAGING (test only)". Resend's published prices on 3 December 2026
(https://resend.com/pricing, no date on the page): free plan 3,000 emails a month and 100 a day; Pro
US$20 a month for 50,000. Which plan Kayak is on was not checked. A staging check sends a handful.

## What staging can cost

Published prices are Cloudflare's, read on 3 December 2026 from the pages named. Everything marked
"estimate" is mine.

### With every switch off

| Service | What staging uses it for | Published allowance and price | What that means |
|---|---|---|---|
| Workers | every page and request | Free plan: 100,000 requests a day, account-wide, no charge. Paid: US$5 a month per account, 10 million requests a month included, then US$0.30 per million | Free plan: no money, but staging spends production's daily allowance (Option A). Paid: inside the included amount (estimate) |
| D1 database | two small databases | Free: 5 million rows read and 100,000 written a day, 5 GB, 10 databases, 500 MB each. Paid: 25 billion read and 50 million written a month included | Two more databases (production has five that this repository names). `representative` data is about 5,400 rows before indexes |
| Durable Objects | one per meeting room in use | Free: 100,000 requests and 13,000 GB-seconds a day. Paid: 1 million requests and 400,000 GB-seconds a month included | Small for a few test meetings (estimate) |
| R2 storage | test recordings and files | 10 GB-month, 1 million writes and 10 million reads a month free; then US$0.015 per GB-month, US$4.50 per million writes (https://developers.cloudflare.com/r2/pricing/, updated 30 Oct 2026) | Capped by the 14-day expiry. A recording is stored in 5 MB parts, one write each |
| Workers Logs | error and request logs | Free: 200,000 events a day, kept 3 days. Paid: 20 million a month, kept 7 days. The pricing page says logs move to "Cloudflare Observability pricing" from 1 December 2026; I have not read that pricing | Unknown after 1 December 2026: check before relying on it |
| Scheduled jobs | none | Free: 5 per account | Staging adds none |

Sources: https://developers.cloudflare.com/workers/platform/pricing/ (updated 18 Nov 2026),
https://developers.cloudflare.com/workers/platform/limits/ (25 Nov 2026),
https://developers.cloudflare.com/d1/platform/limits/ (30 Nov 2026).

So with every switch off, on the free plan, staging costs **no money**; what it costs is a share of
the account's daily allowance. Nothing I can see creates a charge without a switch, apart from R2
storage above 10 GB, which the 14-day expiry is there to prevent. I could not see the account's real
usage or plan from here.

### Each switch

| Switch | What it turns on | Published price | How it is capped |
|---|---|---|---|
| Kayak AI | The Workers AI binding on both staging workers: captions, translation, minutes, summaries | 10,000 units ("neurons") a day free; on the free plan it then fails until midnight UTC; on a paid plan US$0.011 per 1,000 after that. Speech-to-text: about 47 units per audio minute (https://developers.cloudflare.com/workers-ai/platform/pricing/, updated 18 Nov 2026) | **Meet has no cap of its own for Kayak AI.** On the free plan Cloudflare's daily limit is the cap, and it is shared with production: staging captions can use up production's. On a paid plan there is no cap, only billing alerts. The staff portal's assistant is limited to 20 messages a day per person on staging |
| Town-hall media | A Realtime app named `kayak-meet-townhall-staging`; town halls on staging go through Cloudflare's media servers | 1,000 GB free, shared between town halls and the relay, then US$0.05 per GB sent out (https://developers.cloudflare.com/realtime/sfu/pricing/, updated 21 Apr 2026) | Meet's monthly usage gate (`apps/meet/src/usage.ts`). Staging is given 5% of each limit: it stops at 44.5 GB and 415 participant-minutes. Production stops at 947 GB. Together under 1,000 GB |
| TURN relay | A relay key named `kayak-meet-turn-staging`, for people behind strict firewalls | The same 1,000 GB and US$0.05 per GB | The same gate and the same 44.5 GB |
| Real email | Nothing new is created. The workflow leaves in place the email key and approved list you put on the workers, and removes them when the switch is off | Resend's, above | The approved list. Without it staging sends nothing |

Two honest limits on the gate: it counts what each browser reports and its own estimate for town halls,
not Cloudflare's meter; and each copy of Meet counts only its own use, which is why staging has a
fixed 5% share rather than "whatever production has left".

Turning a switch off again removes that service's keys from staging Meet. The relay key and the
Realtime app stay in the Cloudflare account, unused and free, until you delete them (see "Tearing
down").

Decisions for the owner: a spending ceiling for each switch, and whether to set billing alerts in the
Cloudflare dashboard (Billing, Notifications) before any switch is used.

## The checks to run first

These are the ten checks from the release notes, now done on staging before production. Use made-up
accounts. Record each as passed or failed, with the date and who did it.

| # | Check | Needs |
|---|---|---|
| 1 | Record two minutes with a screen share, stop, download it from the staff portal and play it. This is the check that live storage joins the parts. | nothing metered |
| 2 | Record thirty seconds and end the meeting for everyone. Confirm the recording is listed as saved. | nothing metered |
| 3 | Share a screen, then have a colleague join. They should see it at once. | nothing metered |
| 4 | Turn captions on. Speak a sentence in English and one in Hindi. Check both appear, the transcript holds both, and minutes are written when the meeting ends. | Kayak AI |
| 5 | In the workspace, translate one message into Hindi and one into Telugu. | Kayak AI |
| 6 | Sign in as a test client: one wrong code, then the right one. | nothing metered |
| 7 | Join from an iPhone in Safari and from an Android phone. The controls should sit on one row, and stay reachable with chat open. | two real phones |
| 8 | Hold a three-person town hall and check sound and picture. | Town-hall media |
| 9 | Send one invitation email from the staff portal and confirm it arrives. | Real email, with your address in the approved list |
| 10 | Give the staff portal a quick look, since the web framework it shares was updated. | nothing metered |

Check 10 in the release notes also names Learn. Learn has no staging copy, so that half is **not
covered** by staging.

Also look, once: the ribbon is on every page; a link copied from staging starts with the staging
address; a downloaded calendar file opens the staging address.

Checks 1 to 3, 6 and 10 can be done with every switch off.

## Restoring

Cloudflare D1 keeps a history of each database (Time Travel): 30 days on the paid plan, 7 on the free
plan. A restore **overwrites the database in place**; there is no copy to a new database. That is why
a restore is rehearsed on staging and never on production.

The workflow **Staging restore rehearsal** does it, by hand, for the two staging databases only. The
procedure, what to record, and the plan for a production restore are in `docs/meet/migrations.md`.

A restore does not bring back deleted files: R2 has no Time Travel. Files deleted from a bucket are
gone.

## Tearing down

Staging can be removed completely. Do it in the Cloudflare dashboard, by hand, and **read each name
before you confirm: it must end in `-staging`**.

1. Workers & Pages: delete `kayaksa-meet-staging` and `kayaksa-internal-staging`. Deleting a worker
   deletes its Durable Objects and their data.
2. Storage & Databases, D1: delete `kayaksa-meet-staging` and `kayaksa-internal-staging`.
3. R2: empty and delete `kayaksa-meet-staging` and `kayaksa-brand-staging`.
4. Realtime: delete the relay key `kayak-meet-turn-staging` and the app `kayak-meet-townhall-staging`,
   if a switch ever created them.
5. Cloudflare, API tokens: delete the staging token.
6. GitHub: delete the two secrets and the `staging` environment.

Running Deploy staging again afterwards creates everything afresh, with new keys and empty databases.

## Checking this without Cloudflare

| Command | What it shows |
|---|---|
| `npm test` | the email allow-list, the addresses, the ribbon, staging's share of the limits, the guard, the synthetic data |
| `npm run rehearse:staging` | the two workflows' own steps, run against stand-ins for wrangler and Cloudflare |
| `npm run rehearse:staging-sites` | the two staging workers started on this machine from their staging settings: ribbon, links, closed set-up, and a staff member signing in from the portal into Meet |
| `node scripts/staging-guard.mjs workflow .github/workflows/deploy-staging.yml` | the workflow reads two secrets and starts only by hand |
| `npm run rehearse:migrations` | the database migrations, on throwaway local databases |

## What has not been tested

- **The workflow against Cloudflare.** Not run. The rehearsal uses stand-ins: it shows the workflow's
  own logic, not Cloudflare's behaviour. Likely first-run snags: a token permission that is missing;
  the exact text of `wrangler r2 bucket list`; the bucket expiry command.
- **GitHub hiding the workers.dev name** in the log. The workflow asks for it; GitHub does it.
- **The staging sites in a browser on the internet**, phones, the desktop app.
- **Whether the free plan's limits are the account's limits today.**
- **A custom staging address** such as `meet-staging.kayaksa.com`. It is possible only in Option A
  (the domain lives in the production account), needs a token with access to the kayaksa.com zone, and
  a reviewed change to the settings and the guard. The workers.dev address needs none of that.
