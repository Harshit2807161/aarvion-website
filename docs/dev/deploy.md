# Deploy

**Status (2026-11-19): nothing is deployed.** No Vercel project or Atlas cluster exists yet; both
wait on owner actions ([handoff.md](../handoff.md#open-owner-actions-and-blockers)). Everything
on this page is the plan, assembled from `docs/decisions/` and the plans, and is **not verified
here**.

## Target

- **Vercel**, on a Pro team linked to the GitHub repo (the Hobby plan does not allow commercial
  sites, and its cron runs once a day). Functions in Mumbai (`bom1`, pinned by `vercel.json` `regions` and `scripts/vercel-json.test.ts`), next to the database. Both
  facts come from the [project plan](../plan/project-plan.md) ("What the user needs to provide",
  "Performance") and are not verified here.
- **MongoDB Atlas**, Mumbai region.
- Real providers: MSG91 (SMS, needs DLT registration), Resend (email, needs a verified domain),
  Razorpay (test keys first, live keys after KYC), Vercel Blob (private) for prescription files.
  All four adapters are built; their variables are in [setup.md](setup.md#environment-variables)
  and the per-scope table below.
- The site may start on its `vercel.app` URL; email needs a domain.

## Environments

| Scope | `VERCEL_ENV` | Database | Providers | `ALLOW_MOCKS_IN_PROD_BUILD` |
| --- | --- | --- | --- | --- |
| Production | `production` | `MONGODB_DB=aarvion_prod` | real only | never set |
| Preview | `preview` | a separate preview database (another `MONGODB_DB`, or another Atlas project) | mocks allowed | `1`, in the Preview scope only |
| Local | unset | `aarvion` (dev), `aarvion_e2e` (e2e) | mocks | e2e build only |

Rules ([docs/decisions/environments.md](../decisions/environments.md)): set `MONGODB_URI` and
`MONGODB_DB` per scope; never put `ALLOW_MOCKS_IN_PROD_BUILD` in Production or in "All
Environments"; keep Vercel Deployment Protection on for previews. A mock OTP is written to the
`dev_outbox` of whatever database the deploy points at, so a mocks-enabled deploy on the
production database would expose real customers' codes. `isMockForbidden()` therefore also
refuses mocks whenever the database is `aarvion_prod`.

## Environment variables per scope

| Name | Production | Preview |
| --- | --- | --- |
| `MONGODB_URI` | Atlas production cluster | preview cluster or project |
| `MONGODB_DB` | `aarvion_prod` | e.g. `aarvion_preview` |
| `OTP_PEPPER` | its own 64-hex secret | its own, different secret |
| `CRON_SECRET` | its own 64-hex secret (`openssl rand -hex 32`) | its own, different secret (or unset: the cron then answers 500 and does nothing) |
| `APP_URL` | the production URL (also the base for Open Graph and icon URLs and the order link in every SMS and email; unset falls back to `http://localhost:3000`; must be https in production, where `getDeps()` refuses anything else) | set it, or shared links point at localhost |
| `SMS_PROVIDER`, `EMAIL_PROVIDER`, `PAYMENTS_PROVIDER` | `msg91` (or `none` until DLT and MSG91 are ready: email sign-in only), `resend`, `razorpay` (or `none` until online payments go live) | `mock`, `mock`, `fake` (or real providers with test keys) |
| `FILE_STORE` | `blob` | `blob` too: `memory` and `local` are refused whenever `VERCEL_ENV` is set, because files must persist across functions |
| `BLOB_READ_WRITE_TOKEN` | the production private Blob store's token | the preview store's token (a separate store, never production's) |
| `BACKUP_KEY` | its own key, `openssl rand -base64 32` (required by the production gate); keep a copy in the owner's password manager, since no archive can be read without it | its own, different key (or unset: the backup cron then logs `backup skipped` and does nothing) |
| `BACKUP_BLOB_READ_WRITE_TOKEN` | set by connecting the separate private store `aarvion-backups-prod` (Mumbai) with env prefix `BACKUP_BLOB`; required by the production gate. The backup never uses `BLOB_READ_WRITE_TOKEN` | unset: the backup cron logs `backup skipped` (`no_store`) |
| `ALLOW_MOCKS_IN_PROD_BUILD` | unset | `1` |
| MSG91 (`MSG91_AUTH_KEY`, `MSG91_SENDER_ID`, `MSG91_TEMPLATES`; see [setup.md](setup.md)) | the live key, the DLT header and the registered template ids | unset with `SMS_PROVIDER=mock` (and in Production with `none`) |
| Resend (`RESEND_API_KEY`, `EMAIL_FROM`, optional `EMAIL_REPLY_TO`) | the live key and a sender on the verified domain; `getDeps()` refuses an `@resend.dev` sender here | unset with `EMAIL_PROVIDER=mock`; with `resend`, a test key and the `onboarding@resend.dev` sender are allowed |
| Razorpay (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`) | live keys | test keys |
| Google sign-in (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) | both from the production OAuth client ([runbook](runbooks/set-up-google-sign-in.md)), or neither (Google sign-in is off); one alone fails the gate | unset, with `GOOGLE_SIGN_IN_FAKE=1` for the test Google page (refused in production) |
| `ENQUIRY_INBOX` | `aarvionpharmaceuticals@gmail.com` (owner, handoff row 36): the inbox that receives bulk-order enquiries; required by the production gate | a team inbox, or unset: with `EMAIL_PROVIDER=mock` an enquiry email goes to the dev outbox (`bulk-enquiries@aarvion.test`), with `resend` it is skipped (`no_channel`) |

`VERCEL_ENV` and `NODE_ENV` are set by the platform.

**Build-time database (ruling C11):** pages prerender from the DB, so
every Vercel scope needs `MONGODB_URI` and `MONGODB_DB` at build time, a seeded database, and
Atlas network access for Vercel builds. An empty catalogue throws `CatalogueEmptyError` and fails
the build instead of deploying an empty store. The `(store)` layout (`src/app/(store)/layout.tsx`) renders the footer from the live categories, so every customer page build reads the DB (`/api/*` and `/dev/*` sit outside `(store)` and do not; the 404 page reads the same cached categories for its chrome). **Seed the Preview database before the repo is connected to Vercel** (no Vercel project exists yet, so CI, which seeds its own Mongo, is the only build today); otherwise Preview deploys fail closed. Seed `aarvion_prod` before the first production deploy: `pnpm db:indexes && pnpm seed` with that scope's `MONGODB_URI` and `MONGODB_DB` exported. Then create the first admin in each database with `pnpm -s staff` ([runbook](runbooks/manage-staff.md)). Redeploy after a direct database edit.

## SMS and email providers (owner actions)

Production refuses a mock SMS or email provider and Resend's test sender, both when `getDeps()`
builds and again at send time (`assertSendable` in `src/server/notifications/sendable.ts`), so it
stays blocked until Resend is done. SMS can be off; email cannot.

**SMS off (`SMS_PROVIDER=none`, the launch mode).** `smsOffered()`
(`src/server/notifications/sms-config.ts`) is then false: customers and staff sign in by email only,
a phone code is refused (403 `phone_codes_off`), no order SMS is queued, and pages name email only.
Static pages read it at build time, so changing it always needs a redeploy. No `MSG91_*` key is
needed. Turning it on: [register-sms-templates.md](runbooks/register-sms-templates.md), step 5.

- **Resend:** add and verify the sending domain (the SPF and DKIM DNS records Resend lists), then
  set `EMAIL_FROM` to an address on it, for example `Aarvion <orders@aarvion.in>`. In the Resend
  domain settings turn **open tracking and click tracking off**: messages are transactional and
  carry no tracking pixel or rewritten links. Create a sending-only API key for `RESEND_API_KEY`.
- **MSG91 / DLT** (only for `SMS_PROVIDER=msg91`): register the entity and the 6-letter sender id (header) on a DLT portal, register
  the 11 templates word for word, whitelist the site's `https://<domain>/order/` URL, then put the
  header in `MSG91_SENDER_ID` and each MSG91 template id in `MSG91_TEMPLATES`
  ([runbook](runbooks/register-sms-templates.md)). A non-OTP template not yet registered only
  skips that SMS (`no_template`); `otp` is required.

## Cron jobs

`vercel.json` schedules four crons (notify, reconcile, sweep and retention), all behind the same
`CRON_SECRET`:

- `GET /api/cron/notify` **every minute** (`* * * * *`) sends due order SMS and emails from the
  `notifications` outbox (at most 50 a run, claiming stops after 45 s, `maxDuration = 60`; see
  `src/server/notifications/send.ts`). It answers counts only. A run cut off mid-send is safe: an
  expired SMS lease is never resent, an expired email lease is resent under the same idempotency
  key. **A one-minute cron needs Vercel Pro**; on Hobby it would run once a day and every order
  message would wait up to a day. By hand: `curl -H "Authorization: Bearer $CRON_SECRET"
  https://<host>/api/cron/notify`.

`GET /api/cron/reconcile` runs every 10 minutes (`*/10 * * * *`). It settles
what a lost checkout callback or webhook leaves: it captures payments of prepaid orders still
awaiting payment after 15 minutes, cancels ones unpaid after 60 minutes, runs due refunds, polls
refunds requested over an hour ago, and cancels orders on hold for 7 days (at most 50 orders per
step per run; see `src/server/orders/reconcile.ts`).

- **Pro plan needed.** Vercel Hobby runs a cron at most once a day, which would leave unpaid
  orders open and refunds waiting for a day. The 10-minute schedule needs Pro (owner action 4).
- **`CRON_SECRET` per scope.** Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` when the
  variable is set in the project. Set a different secret of at least 32 characters in Production
  and Preview (never "All Environments"). Unset or shorter, the route answers 500
  `server_misconfigured` and does nothing; a wrong header is 401.
- Vercel runs crons on the production deployment only. To run a reconcile on a preview or by hand:
  `curl -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/reconcile` (it answers
  the per-step counts). Overlapping runs are safe.
- The route sets `maxDuration = 60` (seconds), and each step stops starting orders after 9 s
  (`STEP_BUDGET_MS`), leaving the rest for the next run, so a slow gateway in one step never stops
  the later steps from running. After 50 s (`RUN_BUDGET_MS`) the run starts no new step or order. An order already started finishes, so a step can overrun by one
  gateway timeout; a run cut off at the limit is safe, and the next run takes over.
- `GET /api/cron/sweep` runs hourly at minute 23 (`23 * * * *`) with the same `CRON_SECRET` and
  `maxDuration = 60`. It deletes prescription files no live record can reach: staging uploads
  over an hour old whose slot is gone, and `rx/` files over an hour old with no `prescriptions`
  record of their id (at most 5 list pages of 500 keys per prefix and 200 deletions per run; it
  starts no new page after 50 s). Its place in each listing is kept in `sweep_state`, so a
  backlog clears over several runs (a cursor the store refuses is reset, so the next run starts
  over). A Mongo error stops it before any deletion of that page, and the files it had already
  deleted are still recorded in a `files.sweep` audit row with `failed: true`;
  `curl -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/sweep` runs it by hand.
  Deletions cannot be undone: see `src/server/files/sweep.ts` before changing what it keeps.
- `GET /api/cron/retention` runs daily at 02:41 UTC, 08:11 IST (`41 2 * * *`) with the same `CRON_SECRET` and
  `maxDuration = 60`. It deletes prescriptions more than 180 days old (`RX_RETENTION_MS`) that are `rejected`,
  `pending` for a day longer (`RX_PENDING_RETENTION_MS`; new orders refuse them from day 180), or
  `approved` with a validity (`validUntil`) that has ended (never one still usable), with their files, unless an order references them: those are the
  dispensing record and are kept for ever (provisional until owner gate G9). At most 200 per run, oldest
  first, and it starts no new one after 50 s, so a backlog clears over several days. The same rule as the
  erase (`rxReferencedByOrder`) is checked again inside each delete's transaction. A file whose delete fails
  is left to the hourly sweep. A run that deleted anything writes one `retention.run` audit row (counts
  only); `curl -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/retention` runs it by hand and
  answers the counts. Deletions cannot be undone: see `src/server/privacy/retention.ts` before changing what it keeps.
- `GET /api/cron/backup` runs hourly at minute 7 (`7 * * * *`, same `CRON_SECRET`, `maxDuration = 120`):
  one snapshot read, one AES-256-GCM archive in the backup Blob store (`BACKUP_BLOB_READ_WRITE_TOKEN`) under `backups/db/`, then
  archives older than 7 days are deleted (best effort). Without `BACKUP_KEY` it does nothing
  (`{ skipped: "no_key" }`). Restoring: [restore-from-backup.md](runbooks/restore-from-backup.md).
- **TTL indexes of H10 and D1** (`audit_logs.at_ttl` 8 years, `audit_logs.at_ttl_account_180d` 180 days, `carts.updatedAt_ttl` 180 days, and `privacy_requests.closedAt_ttl_180d`
  from H9) are created by `pnpm db:indexes`, not by the deploy. Run it after the deploy, then `pnpm db:indexes --check`
  (it reports them `missing` until then). It first drops the 3-year `privacy_requests.closedAt_ttl` if present,
  which MongoDB would not let its replacement share a key with (`SUPERSEDED` in `src/server/db/indexes.ts`). A TTL period
  change needs a new index name and an entry there, never an edit in place (`docs/decisions/db.md`).
- **Enquiry indexes of B1** (`enquiries.expiresAt_ttl`, `phone`, `email`, and `status_id` for the staff Enquiries
  list) are created by `pnpm db:indexes` too: on every existing database (Preview, and production once it exists)
  run `pnpm db:indexes --check`, then `pnpm db:indexes`, after the deploy that adds them; until then the list scans.
- **Google sign-in indexes** (`users.googleSub_unique`, `google_signins.expiresAt_ttl`): run
  `pnpm db:indexes --check`, then `pnpm db:indexes`, on every existing database **before** setting
  the Google values in that scope. Until `googleSub_unique` exists, nothing at the database stops
  two accounts holding one Google account.
- With `PAYMENTS_PROVIDER=none`, every gateway check fails (`payments_disabled`): a prepaid order
  still awaiting payment is checked six times, then left for staff with a
  `payment.check_blocked` audit row. Switching a store with prepaid orders to `none` therefore
  hands those orders to staff. It is not an env-only switch: while `SITE_CONFIG.onlinePayments` is
  on, the production gate refuses `none` and the build fails, so turn `onlinePayments` off in the
  same deploy (a code change) before setting `PAYMENTS_PROVIDER=none`.

## Prescription file store (Vercel Blob, private)

- Create **two private Blob stores**, one connected to the Production scope and one to Preview,
  so preview uploads never land beside real prescriptions. Connecting a store sets
  `BLOB_READ_WRITE_TOKEN` in that scope; set `FILE_STORE=blob` there as well (expose both at
  build time too).
- Create the production store in the Mumbai region (`bom1`) if Vercel offers it, next to the
  functions and the database. Whether prescription files must stay in India is the owner's legal
  call; S3 Mumbai is the project plan's fallback (provisional ruling, Phase K+R plan).
- **Build gate:** Vercel runs `pnpm vercel-build` (first `scripts/copy-pdfjs.ts`, which copies the pinned pdf.js into
  `public/admin-viewer/pdfjs/` for the staff prescription viewer, then `scripts/vercel-build-gate-run.ts`, then `next
  build`), which fails the build when `FILE_STORE` is not `blob` or `BLOB_READ_WRITE_TOKEN` is
  missing, naming the keys only (and, in production, on any [production gate](#production-gates)
  problem). At runtime the same mistake fails only file access with an
  `EnvError` (the store resolves lazily), never login.
- Blobs are written `access: "private"` with exact keys (`rx/<userId>/<rxId>.<ext>`,
  `rx-staging/…`) and no overwrite; they are read only through the app's ownership-checked
  handlers. Never hand out a blob URL, `downloadUrl` or a read-capable token.
- **Merge all of R5 before the first deploy.** R5 landed in five PRs (#224, #231, #233, #234, #236).
  Deployed part-way, finalise would be live with PDFs untraced (until E), and under `blob` staging
  would answer `mode: "client-token"` with no token route (until D).
- **What Vercel needs for uploads:** `FILE_STORE=blob` and the scope's `BLOB_READ_WRITE_TOKEN`
  (connecting the private store sets it), at build time and at run time. Under `blob` the browser
  uploads the file straight to Blob with a client token from `POST /api/prescriptions/blob-token`,
  pinned to its staging key (Vercel functions take at most 4.5 MB of body, the cap is 8 MiB); the
  `PUT /api/prescriptions/staging/[id]` route answers 404 there.
- **The PDF check on Vercel:** it runs `src/server/prescriptions/pdf-worker.mjs` in a worker
  thread, and Next emits that file as a plain asset whose `import "pdf-lib"` resolves at run time.
  `next.config.ts` lists `pdf-lib` in `serverExternalPackages`, and `pdf-scan.ts` imports it once
  (never called), so file tracing copies `pdf-lib`, `@pdf-lib/*`, `pako` and `tslib` into the
  function. `pnpm check:rx-trace` (`scripts/check-rx-trace.ts`, run by the CI `build` job after
  `pnpm build`) fails unless all five rx routes' `.nft.json` traces list the top-level
  `node_modules/pdf-lib` link, the pdf-lib and sharp packages, their hashed
  `.next/node_modules/<pkg>-<hash>` links and the `pdf-worker.*.mjs` asset.
- **Duration and memory:** the finalise route exports `maxDuration = 60`. Memory cannot be set in
  `vercel.json` under Fluid compute; the project default (Standard, 2 GB / 1 vCPU) is enough for
  one PDF scan per instance (a hostile object stream can take several hundred MB before the 1 s
  parse timeout, which starts once the worker has imported pdf-lib; a worker start slower than 5 s
  answers a retryable `busy`). Keep it at Standard or above in Project Settings, Functions.
- **Smoke:** `e2e/rx-upload.spec.ts` uploads a PNG and a one-page PDF against the built server
  (`FILE_STORE=memory`). After the first Preview deploy, repeat the same flow by hand against the
  Preview URL (with Blob), and check that a public-access client upload is refused (R7).
  Until then every PDF would fail closed (refused as `corrupt`) in production.
- Never set `DEBUG` (or `NEXT_PUBLIC_DEBUG`) containing `blob` on a Vercel scope: the SDK then logs
  pathnames and request headers.

## First deploy (planned)

The steps, in order, are in [runbooks/deploy-to-production.md](runbooks/deploy-to-production.md):
owner gates, env per scope, `pnpm db:indexes --check` then `pnpm db:indexes` and `pnpm seed`,
`pnpm staff list`, the deploy and its build gate, `pnpm smoke:prod <url>` (the scripted smoke:
health, start pages, headers per route class, robots and sitemap hosts, product metadata, closed
dev routes, anonymous 401s), the manual smoke, the Lighthouse set-up and the rollback. Do not
copy the steps here; edit the runbook.

`/api/health` answers with one of these bodies; every body also carries `"version"` (for example
`{"status":"ok","version":"0.1.0","db":"ok"}`), so match fields, never the whole string:

| Fields | Status | Meaning |
| --- | --- | --- |
| `status: "ok", db: "ok"` | 200 | env valid, DB pinged within 3.5 s |
| `status: "ok", db: "skipped"` | 200 | no `MONGODB_URI` outside production |
| `status: "error", db: "unconfigured"` | 503 | no `MONGODB_URI` in a production-like runtime |
| `status: "error", db: "misconfigured"` | 503 | an env var is invalid (the log names the key) |
| `status: "degraded", db: "down"` | 503 | the DB did not answer the ping |

## Security headers

Since H1, every response carries security headers from `src/config/security-headers.ts`, served
statically by `next.config.ts` `headers()` (`poweredByHeader: false`, so no `X-Powered-By`):

| Paths | Class | CSP | Framing |
|---|---|---|---|
| every page outside `/admin`, `/admin-viewer`, `/api`, `/media` (404s and `/_next/*` included) | `store` | the customer-document policy: Razorpay Checkout.js and its frame, the Blob upload API | `frame-ancestors 'none'`, `X-Frame-Options: DENY` |
| `/admin`, `/admin/**` | `admin` | the store policy without Razorpay or Blob, `frame-src 'self'`, and `script-src 'self' 'nonce-<per request>' 'strict-dynamic'` with no `'unsafe-inline'`; set by `src/proxy.ts`; the static table serves the nonce-less fallback `script-src 'self'` that the proxy replaces | as store |
| `/admin-viewer/**` | `adminViewer` | D16's pdf.js policy, plus ACAO `*` and CORP `cross-origin` | `frame-ancestors 'self'`, `SAMEORIGIN` |
| `/api/**` (but the file routes), `/media/**` | `api` | `default-src 'none'` | `frame-ancestors 'none'`, `DENY` |
| `/api/prescriptions/:id/file`, `/api/admin/prescriptions/:id/file` | `rxFile` | the route's own (`sandbox`), with its own `nosniff`, `no-referrer` and CORP | `DENY` |

HSTS (`max-age=63072000; includeSubDomains`, no `preload` until owner gate G1),
`Permissions-Policy` and `Cross-Origin-Opener-Policy: same-origin-allow-popups` are on every
response. Documents keep `'unsafe-inline'` in `script-src`: the H1 spike showed that with only the
film flag's hash, Next 16.4's inline RSC bootstrap is blocked and no page hydrates. `next dev`
adds `'unsafe-eval'` and `ws:`; a Vercel build adds `upgrade-insecure-requests`.

- `/admin/**` and `/api/admin/**` also send `X-Robots-Tag: noindex, nofollow` (and `robots.txt` disallows `/admin`).
  Admin documents must render per request, because the nonce exists only for a request-time render;
  they are never served from the CDN cache.
- Check: `curl -sI https://<host>/ | grep -i -E 'content-security|strict-transport|x-frame'`; for the admin,
  `curl -sI https://<host>/admin | grep -i -E 'content-security|x-robots'` shows a different nonce on every call.
- A blocked resource shows as a `securitypolicyviolation` console error; there is no report
  endpoint. A new third-party host needs a ruling naming the feature, then an edit to
  `security-headers.ts` and its test.
- Keep `NEXT_PUBLIC_VERCEL_BLOB_API_URL` and `VERCEL_BLOB_API_URL` unset: either moves the Blob
  upload host outside `connect-src` (R21).
- Not yet verified: whether the real Razorpay Checkout.js contacts hosts beyond
  `checkout.razorpay.com` and `api.razorpay.com`, and whether the Vercel Toolbar on Previews
  (`vercel.live`) is blocked. H16 step 3 runs the real Checkout.js in test mode on a Preview first.

## Production gates

With `VERCEL_ENV=production` the production gate (`src/server/production-gate.ts`,
`productionGateProblems()`) refuses an unsafe or incomplete configuration twice:

- **At build:** `pnpm vercel-build` runs `scripts/vercel-build-gate-run.ts` before `next build`. It
  prints one `vercel-build gate: KEY rule` line per problem (key names only, never a value) and
  exits 1, so the deploy fails.
- **At boot:** `src/instrumentation.ts` `register()` runs the same check on the Node runtime and
  throws a `ProductionGateError` listing the keys, so a function whose env was edited after the
  build refuses to serve.

Previews, CI, the e2e build (`ALLOW_MOCKS_IN_PROD_BUILD=1`, no `VERCEL_ENV`) and `pnpm dev` are not
checked. Read the gate's `vercel-build gate:` lines in the Vercel build log to see the list; never
run a production build or export production secrets on a laptop (see
[deploy-to-production.md](runbooks/deploy-to-production.md), step 2). Each key below is a problem
when it fails, in this order:

| Key | Refused when |
| --- | --- |
| `PENDING_ROUTES` | `src/config/routes.ts` still lists a route (empty since P9; it listed `/checkout` until O17 and the account pages until P) |
| `APP_URL` | unset, not a URL, not `https:`, or host `localhost`, `*.localhost`, `127.x.x.x`, `[::1]`, `[::]`, `0.0.0.0` or an IPv4-mapped loopback (`[::ffff:127.0.0.1]`) (`getDeps()` also refuses non-https at run time, N9) |
| `MONGODB_URI` | unset |
| `MONGODB_DB` | not exactly `aarvion_prod`, or the URI path names another database |
| `CRON_SECRET`, `OTP_PEPPER` | unset or shorter than 32 characters once trimmed |
| `SMS_PROVIDER` | not `msg91` or `none` (unset means the `mock` default) |
| `EMAIL_PROVIDER` | not `resend` |
| `PAYMENTS_PROVIDER` | not `razorpay` or `none`, or `none` while `SITE_CONFIG.onlinePayments` is on (the footer and terms would promise online payment) |
| `ALLOW_MOCKS_IN_PROD_BUILD`, `ONLINE_PAYMENTS_PREVIEW`, `GOOGLE_SIGN_IN_FAKE` | set |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | one set without the other, or invalid (the id must end in `.apps.googleusercontent.com`) |
| `RAZORPAY_KEY_ID` | with `razorpay`: unset or malformed, or `rzp_test_` while `SITE_CONFIG.onlinePayments` |
| `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | with `razorpay`: unset |
| `MSG91_AUTH_KEY`, `MSG91_SENDER_ID`, `MSG91_TEMPLATES` | with `msg91`: unset, or refused by the env schema (the template map needs `otp` and 8–40 character ids) |
| `RESEND_API_KEY` | with `resend`: unset or not `re_…` |
| `EMAIL_FROM` | with `resend`: unset, not `Name <address>`, or at `resend.dev` |
| `ENQUIRY_INBOX` | unset or not an email address (bulk-order enquiries would be stored and never seen) |
| `FILE_STORE` | not `blob` (the build gate refuses this on every Vercel scope) |
| `BLOB_READ_WRITE_TOKEN` | unset (every Vercel scope too) |
| `BACKUP_KEY` | unset, or not base64 for exactly 32 bytes |
| `BACKUP_BLOB_READ_WRITE_TOKEN` | unset (connect the backup Blob store to Production) |
| `DEBUG`, `NEXT_PUBLIC_DEBUG` | contains `blob` (the Blob SDK then logs its requests) |
| `SITE_CONFIG` | any `pendingLegalFields()` (drug licence numbers, GSTIN, customer care phone and email; no opening hours since 2026-12-20); all are set since D1 |
| `NODE_ENV` | `development` (`next.config.ts` would add `'unsafe-eval'` and `ws:` to the CSP) |
| any other key | refused by the env schema in `src/server/env.ts` (`envProblemKeys()`), for example `EMAIL_REPLY_TO=support` (not an email), a `FAKE_PAYMENTS_SECRET` under 32 characters or an unknown `NODE_ENV`. Without this row such a deploy would pass the gate and then answer 500 on every `getEnv()` caller, and `/api/health` 503 `misconfigured`. The message names the key, never the value (H16 I1) |

Since D1 neither `PENDING_ROUTES` nor `SITE_CONFIG` refuses a build: a production build passes once the env is right.

The build also prints one line that does not fail it: `vercel-build gate: note: MSG91_TEMPLATES has
no id for: …` lists the SMS templates (names only) that have no MSG91 id yet; each of those SMS is
skipped until its DLT template is registered ([register-sms-templates.md](runbooks/register-sms-templates.md)).

The gate does not see:

- policy facts that live only in page copy. Before launch, replace each `<Pending />` in
  `src/app/(store)/legal/` with the owner's text: the privacy policy's data storage location and
  retention periods (handoff owner action 23), and the terms of use's liability limits and
  governing law (owner action 24);
- the Sign out action (P5 builds it under the account rail; H16 and H17 check it is present);
- whether the production database has an active admin (H5's smoke and runbook).

## Other launch steps

Phase H (security headers, log redaction, privacy rights and retention, the production gate,
index drift detection, Lighthouse CI and the deploy runbook) is built. What remains is the owner's:
the [H17 owner checklist](runbooks/deploy-to-production.md#h17-owner-checklist) and the
[backup, restore and alerting setup](runbooks/back-up-and-restore.md).

- **Go-live: online payments.** Every page that names a payment method reads `onlinePaymentsOffered()`, the switch checkout uses (the home sections, terms, footer and cart), so they cannot disagree. `SITE_CONFIG.onlinePayments` (`src/config/site.ts`) is `false`, so
  the footer's payment line says only "Cash on delivery", and the terms of use offer only cash on
  delivery and name no online method. Once live Razorpay keys exist and prepaid checkout works
  (plan Stage 6), flip it to `true` in the same PR: the footer line then adds UPI, cards and
  netbanking through Razorpay, and the terms switch to paying online through Razorpay or by cash
  on delivery, with the pay-first and refund rule and the further 10% off online orders (bump `POLICY_VERSION` in
  that PR: the published terms change). Never flip it earlier; the site must not claim
  methods that do not work.

## If a deploy fails

See [runbooks/handle-a-failed-deploy.md](runbooks/handle-a-failed-deploy.md).
