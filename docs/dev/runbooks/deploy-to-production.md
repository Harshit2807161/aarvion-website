# Runbook: deploy to production

Do this for the first production deploy, and re-read steps 3, 5 and 6 for every later deploy that
changes indexes, env or the headers. Nothing here has been run against a real Vercel project or
Atlas cluster yet: H17 is its first real run, so correct this page with whatever it finds.

Long procedures live elsewhere and are linked, not copied: env per scope and the production gate
in [deploy.md](../deploy.md), the CI and Lighthouse setup in [ci.md](../ci.md), owner actions in
[handoff.md](../../handoff.md#open-owner-actions-and-blockers), the staff commands in
[manage-staff.md](manage-staff.md), and erases in [handle-a-privacy-request.md](handle-a-privacy-request.md).

Who does it: the **owner** does steps 1, 2 and 7 (they need the Vercel, GitHub and provider
accounts); a **developer with Atlas access** does steps 3 and 4 from a checkout; steps 5, 6 and 8 are
either, and the manual smoke (6.3) needs the G13 person's phone.

Use a shell for the one scope you mean, and keep the URI out of history, files and chat:
`read -rs MONGODB_URI && export MONGODB_URI MONGODB_DB=aarvion_prod`. Every database command
prints `database: <name>` first; if it is not `aarvion_prod`, stop.

## 1. Owner gates

Check each gate is done (the table is in the
[Phase H plan](../../superpowers/plans/2026-11-30-phase-h-hardening.md), "Owner gates", with the
handoff row numbers). Tick them off here, in the PR or issue tracking the launch.

| Gate | Needed before |
| --- | --- |
| G1 domain (and any HSTS `preload` decision) | email OTP, the verified Resend sender |
| G2 DLT registration at MSG91 | real SMS ([register-sms-templates.md](register-sms-templates.md)) |
| G3 Vercel Pro team, Previews protected, Lighthouse setup (step 7 below) | previews, crons, Lighthouse |
| G4 Atlas (Mumbai), Preview and Production databases seeded and indexed | any build |
| G5 two private Blob stores, `FILE_STORE=blob` per scope, the residency call | uploads |
| G6 Razorpay live keys, webhook, then set `SITE_CONFIG.onlinePayments` to `true` in `src/config/site.ts` (with a new `POLICY_VERSION`). Until that is deployed checkout refuses online payment and the 10% off it, and every page says cash on delivery only | online payments only; COD launches without it |
| G7 licence, GSTIN and customer care: in `SITE_CONFIG` since D1. The owner confirmed on 2026-12-19 that Aarvion may sell at retail online; add the retail licence number if it is a different one | — |
| G8 privacy and terms: decided by the owner and published (D1); counsel may review | — |
| G9 lawyer's view of what an erase keeps | the first real erase |
| G10 copy approvals ([copy-approvals.md](../../owner/copy-approvals.md)) | launch |
| G11 Safari / iOS and Android check, Preview upload smoke | step 6 |
| G12 `lighthouse` as a required check | making Lighthouse a merge gate (optional for launch) |
| G13 a team phone number and email, and a staff account on `aarvion_prod` | step 6 |
| G14 GST invoice issuer and HSN codes | not needed for launch (the invoice download stays open) |

## 2. Environment per scope

- Set every variable for Production and Preview from [deploy.md](../deploy.md#environment-variables-per-scope).
  The gate keys that refuse a production build are the table under
  [Production gates](../deploy.md#production-gates). The gate runs inside Vercel's build (step 5):
  read its `vercel-build gate:` lines in the build log. **Never** run a production build on a
  laptop or export production secrets (`CRON_SECRET`, `OTP_PEPPER`, Razorpay, Blob) into a local shell.
- Google sign-in: set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` together in Production only
  ([set-up-google-sign-in.md](set-up-google-sign-in.md)), after `pnpm db:indexes` has created
  `users.googleSub_unique`, and only once the pages show Google on the account page (rulings,
  "Sign in with Google"), or leave both unset to launch without it. `GOOGLE_SIGN_IN_FAKE` stays
  unset there (Preview may use it).
- Keep `ALLOW_MOCKS_IN_PROD_BUILD` unset in Production. Never share a Blob store, a database or a
  secret between scopes.
- `NEXT_PUBLIC_VERCEL_BLOB_API_URL` and `VERCEL_BLOB_API_URL` stay **unset** in every scope: either
  moves the Blob upload host outside the CSP `connect-src` (R21).
- `FILE_STORE=blob` and `BLOB_READ_WRITE_TOKEN` (the Production store's) must be set **before any
  `pnpm privacy erase`**: against production it refuses without both
  (`file_store_required`), because the files are not reachable from a laptop otherwise.
- `ENQUIRY_INBOX` is `aarvionpharmaceuticals@gmail.com`. The store deletes an enquiry after 180 days, but
  not its copy in that mailbox: the privacy policy says so, and the owner clears old ones by hand.
- The privacy policy says the database is Atlas in Mumbai. If that changes, change the policy first.
- Confirm the Vercel project runs `pnpm vercel-build` with no dashboard override, and that
  `check:rx-trace` stays a required CI check (handoff row 27).
- Confirm the project's region setting matches `vercel.json` (`"regions": ["bom1"]`).

## 3. Database

Before the first deploy, the backup tier, a restore drill and the alert recipients are in place
([back-up-and-restore.md](back-up-and-restore.md)). Before any hand-run command below on a database
with real orders, note the UTC time or take a snapshot (that page, section 2).

From a checkout of `main` with dev dependencies installed (`tsx` is a devDependency), with the
shell variables above pointing at `aarvion_prod`:

```
pnpm db:indexes --check    # read-only: lists every difference; on a FRESH database it lists
                           # everything and exits 1, which is expected: carry on
pnpm db:indexes            # creates what is missing; idempotent, matches by name
pnpm seed                  # insert-only; an empty catalogue fails every build
pnpm catalogue:migrate --check   # read-only: what the catalogue migrations would change
pnpm catalogue:migrate --confirm-production   # applies them (compare-and-set; idempotent; never deletes)
```

`pnpm catalogue:migrate` brings a database seeded from an older `data/products.json` up to date:
the seed's inserts, then each migration in `src/server/catalogue/migrations.ts`. A field staff
changed since is a **conflict**: left alone, printed, and the run exits 1 for a person to decide
(fix it in the admin, or leave it and record that with
`--accept <slug>.<group>`, e.g. `--accept sysnet-ultra.photos`; later runs then report it as
accepted and exit 0, until someone changes that field again; the acceptance is in the audit trail). Like `pnpm staff`, it prints `database: <name>` first and refuses a write to
`aarvion_prod` without `--confirm-production`. Run it before the deploy that ships a catalogue change builds,
since pages prerender from the catalogue; a direct database write does not expire a running
deployment's cache.

On a database that predates H9's and D24's index changes, also drop the three superseded indexes
by hand. Run each command by itself, once per database (the replacements are `status_updatedAt_id`,
`userId_createdAt_id` and `at_id`; `--check` lists the old ones as unregistered until they are gone):

```
mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); d.orders.dropIndex("status_updatedAt")'
mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); d.privacy_requests.dropIndex("userId_createdAt")'
mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); d.audit_logs.dropIndex("at_desc")'
```

Then run `pnpm db:indexes --check` again: it must report no differences. On a database created
after H9, `dropIndex` answers "index not found": that is fine, go on.

## 4. Staff

`pnpm -s staff list` must show at least one **active admin** (ideally two, and the G13 person).
If not, grant one: [manage-staff.md](manage-staff.md#create-the-first-admin-once-per-database)
(`--confirm-production` is required against `aarvion_prod`).

## 5. Deploy and watch the build gate

**First production deploy:** #545, #548, #549 and #550 must be in it together. A browser tab left open on the old
price rule cannot price the new packs.

Deploy `main` (merging to `main` deploys it; or Redeploy without cache in Vercel). Watch the build
log: `vercel-build gate:` lines name keys (never values) that fail the production gate;
[handle-a-failed-deploy.md](handle-a-failed-deploy.md) maps each failure to a fix. After the
build, open the deployment's function logs once: a `ProductionGateError` at boot means an env
edit after the build.

## 6. Smoke

1. **Scripted** (anonymous, read-only, prints no body or secret):

   ```
   pnpm smoke:prod https://<production host>
   ```

   One line per check, exit 1 on any failure: health, every start page, the exact headers per
   route class, robots and sitemap hosts (no `localhost`), the product page's one JSON-LD Product
   and its absolute `https` `og:image`, `/dev/outbox` 404, the 401s and no `x-powered-by`. It
   skips the prescription file class (that needs a session; `e2e/headers.spec.ts` covers it).
   Run `pnpm smoke:prod http://localhost:3100` against `pnpm start` to rehearse. Each request
   times out after 15 s (that check fails with "timed out"). Run it against the **`APP_URL`
   host**: robots, sitemap and `og:image` are compared to the host you pass, so the deployment's
   own `*.vercel.app` URL fails them unless it is `APP_URL`.

   **If it fails**, read the table in
   [handle-a-failed-deploy.md](handle-a-failed-deploy.md#if-the-scripted-smoke-fails): it says per
   check whether to roll back now (step 8) or triage. A header line prints expected and received
   values. On a `*.vercel.app` host the `strict-transport-security` line may differ because Vercel
   sets its own value there; that caveat and how to judge it are in the same table.

2. **Preview checks** (do these on a Preview first, since production admin needs a staff login):
   - exactly **one** CSP header on admin pages:
     `curl -sI https://<preview>/admin | grep -ci '^content-security-policy'` prints `1`, with a
     different nonce on each call. If Vercel's Deployment Protection answers instead, send the
     bypass header from your own shell, never a shared secret.
     **If it prints `2`**, staff cannot use the admin (the static fallback blocks Next's
     nonce-stamped bootstrap): merge the held branch `fix/admin-csp-single-header`, which removes
     the static admin fallback so `/admin` relies on the proxy's nonce policy alone (H16 I2), and
     check again on its Preview.
   - `/admin-viewer/pdfjs/` is served (`copy-pdfjs` puts it there during `vercel-build`; it is
     gitignored): `curl -sI https://<preview>/admin-viewer/pdfjs/pdf.min.mjs` and
     `.../pdf.worker.min.mjs` answer 200 with the viewer CSP and `X-Frame-Options: SAMEORIGIN`.
   - **Real Safari** (macOS and an iPhone): sign in as staff, open a prescription in the viewer
     for a photo and a PDF; it must render, with no CSP violation in the console. Chromium and
     Firefox are not a substitute. (This is also handoff row 29, owner gate G11.)

3. **Manual smoke on production** (G13's team number and email):
   - a real OTP arrives by email (and by SMS, unless `SMS_PROVIDER=none`), and signs in; with `none`,
     `/login` shows no Mobile tab;
   - a staff COD test order is placed, then cancelled by staff; check the customer messages for
     both;
   - an Rx upload (Blob) and view; the Safari / iOS and Android Chrome checks of the file view
     (G11), and the Preview upload smoke if not yet done (handoff row 28);
   - Google's Rich Results test on a product URL;
   - a WhatsApp link preview of a product URL (title, image);
   - Lighthouse mobile on `/` and a product page (budgets in [ci.md](../ci.md));
   - for a week afterwards, watch OTP send volume and 429s (mobile carrier NAT can put many
     shoppers behind one address: handoff "Deploy blockers" 9).

## 7. Lighthouse on Previews (G3), once

Full text in [ci.md](../ci.md); the order matters:

1. Keep Vercel Git Fork Protection **on**. **Never authorize a fork's deployment without reading
   its `.github/` diff.**
2. Create the GitHub Environment `lighthouse` (Settings, Environments) and set its **deployment
   branches to the default branch only BEFORE adding `LHCI_BYPASS_SECRET` to it**. GitHub may have
   auto-created it with no branch policy; set the policy either way.
3. Confirm **no repository or organization secret** named `LHCI_BYPASS_SECRET` exists.
4. Add a separate Vercel "Protection Bypass for Automation" secret for Lighthouse (not the one
   exposed to deployments) as `LHCI_BYPASS_SECRET` in that Environment only.
5. Set the repository variable `LIGHTHOUSE_PREVIEW_HOST_SUFFIX` to `-<team-slug>.vercel.app`.

## 8. Roll back

In Vercel, Deployments, open the previous good production deployment and **Promote** it (no code
change; confirm with `pnpm smoke:prod`). Then follow
[handle-a-failed-deploy.md](handle-a-failed-deploy.md): fix forward on a `fix/` branch or open a
revert PR; never force-push or reset `main`. After an Instant Rollback Vercel stops auto-assigning
production domains to new deployments (check Vercel's current docs), so the fix-forward deploy
will not go live until you **Promote** it too. Promote does not undo database changes. Most index
changes only add, so an older deployment keeps working.

**Rolling back the 180-day retention (D1).** A revert alone leaves both TTL indexes deleting rows for
good, and the older code's `pnpm db:indexes` then fails with `IndexOptionsConflict`. In this order:

1. Stop the deletion first. Run each command by itself, once per database:

   ```
   mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); d.audit_logs.dropIndex("at_ttl_account_180d")'
   mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); d.privacy_requests.dropIndex("closedAt_ttl_180d")'
   ```

2. Promote the older deployment: its retention cron uses the older, longer prescription period.
3. Revert the PRs, then run `pnpm db:indexes` from the reverted checkout. It creates the 3-year
   `closedAt_ttl` again. `pnpm db:indexes --check` must then report no differences.
4. Change `/legal/privacy` back too (the revert does). Rows already deleted come back only from a backup.

## Launch checklist

The full owner list from the Phase H finish review is the next section; this is the short form to
tick in the launch issue.

- [ ] Gates G1–G11 and G13 done (step 1); G6 only if online payments launch.
- [ ] Backup tier with point-in-time restore, one restore drill done, alert recipients named
      ([back-up-and-restore.md](back-up-and-restore.md)).
- [ ] Production env set in Vercel; the build log shows no `vercel-build gate:` line (steps 2, 5).
- [ ] `pnpm db:indexes --check` clean after the index drops, seed done, an active admin (steps 3, 4).
- [ ] Deployed from `main`; build gate green; `pnpm smoke:prod` all PASS (steps 5, 6).
- [ ] Preview checks: one CSP on admin, `/admin-viewer/pdfjs/` served, real Safari viewer (step 6).
- [ ] Manual smoke done; week-one watch on OTP volume and 429s scheduled.
- [ ] `/legal/privacy` still true of this deploy: the Atlas region, and Vercel Blob, MSG91, Resend and Razorpay as named (MSG91 is not named while `SMS_PROVIDER=none`).
- [ ] KR8 M4: `CART_UI_STORAGE_KEY` and `forgetLegacy` removed (done in the PR that added this
      runbook: the pre-launch cart-key cleanup is no longer needed once nobody holds the key).
- [ ] CHANGELOG updated, [handoff.md](../../handoff.md) current, this runbook corrected.

## H17 owner checklist

From the Phase H finish review (H16, 2026-12-18). Everything here is done outside the code.
Production refuses to build or boot until section B is right and until section E's
`SITE_CONFIG` facts are in code. Handoff "Open owner actions" has the per-row detail.

**A. Accounts and registrations**

1. **Domain** (G1): DNS at a registrar you control. HSTS stays without `preload` until you decide.
2. **Resend** (G2): add the domain, verify SPF, DKIM and DMARC, turn **open and click tracking
   off**, and create a sending-only API key.
3. **MSG91 and DLT** (G2; put off by the owner on 2026-12-19: the store launches with
   `SMS_PROVIDER=none` and this can follow): register the entity and the six-letter header; register the
   **11 templates** word for word from [register-sms-templates.md](register-sms-templates.md)
   (`otp`, `order_placed`, `rx_approved`, `rx_rejected`, `shipped`, `delivered`, `cancelled`,
   `refunded`, `out_of_stock`, `returned_to_sender`, `on_hold`); whitelist `https://<domain>/order/`. Only
   `otp` is enforced by the gate: a missing order template silently skips that SMS.
4. **Vercel Pro team** linked to GitHub (G3): Deployment Protection on Previews and Git Fork
   Protection on (never authorize a fork deployment without reading its `.github/` diff); the build
   command is `pnpm vercel-build` with no dashboard override; region `bom1`; Functions memory
   Standard (2 GB) or above. Per-minute crons need Pro.
5. **MongoDB Atlas, Mumbai** (G4): a production cluster and a separate Preview database or project,
   each with a least-privilege database user; network access for Vercel builds and functions;
   **a tier with continuous backup and point-in-time restore, one restore drill, and named alert
   recipients** ([back-up-and-restore.md](back-up-and-restore.md)). On Flex, the hourly backup
   to Blob is the only copy newer than a day: do its drill too ([restore-from-backup.md](restore-from-backup.md)).
6. **Vercel Blob** (G5): two **private** stores, Production (`bom1` if offered) and Preview, never
   shared. Decide data residency.
7. **Razorpay** (G6; cash on delivery can launch without it): test keys first, for the Preview run
   (D5); then KYC, live keys and **automatic capture** on; a webhook to
   `https://<domain>/api/payments/webhook` with `payment.captured`, `payment.failed`,
   `order.paid`, `refund.processed` and `refund.failed`, and its secret.
8. **GitHub** (G3, G12): step 7 above, in that order. Keep `check:rx-trace` a required check;
   `lighthouse` as a required check is optional (G12).
9. **Logs and alerts**: a Vercel log drain or alert on error lines, or a named daily reader of
   `/admin/queues`, `/admin/notifications` and `/admin/enquiries`
   ([back-up-and-restore.md](back-up-and-restore.md#5-alerts-and-who-reads-them)).

**B. Production environment variables** (Production scope only, never "All Environments";
Preview gets its own, different values; the full rules are the gate table in
[deploy.md](../deploy.md#production-gates))

| Variable | Value |
| --- | --- |
| `APP_URL` | `https://<your domain>` (not a loopback or `.localhost` host) |
| `MONGODB_URI` | the Atlas production URI (a path database, if any, must be `aarvion_prod`) |
| `MONGODB_DB` | `aarvion_prod` |
| `CRON_SECRET`, `OTP_PEPPER` | each `openssl rand -hex 32` (at least 32 characters), different from Preview |
| `SMS_PROVIDER` | `none` at an email-only launch (no `MSG91_*` key), or `msg91`, with `MSG91_AUTH_KEY`, `MSG91_SENDER_ID` (six capitals) and `MSG91_TEMPLATES` (JSON with `otp` and all 11 templates) |
| `EMAIL_PROVIDER` | `resend`, with `RESEND_API_KEY` (`re_…`) and `EMAIL_FROM` = `Name <address@your-domain>` (not `resend.dev`). `EMAIL_REPLY_TO` is optional but must be a valid email if set: the gate refuses any key the env schema refuses |
| `PAYMENTS_PROVIDER` | `none` at a cash-on-delivery launch, or `razorpay` with `RAZORPAY_KEY_ID` (`rzp_live_…` once online payments are on), `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` |
| `ENQUIRY_INBOX` | `aarvionpharmaceuticals@gmail.com` (handoff row 36) |
| `FILE_STORE` | `blob` (build and run time) |
| `BLOB_READ_WRITE_TOKEN` | set by connecting the Production Blob store |
| `BACKUP_KEY` | `openssl rand -base64 32`, different from Preview; save it in the owner's password manager too ([restore-from-backup.md](restore-from-backup.md)) |
| `BACKUP_BLOB_READ_WRITE_TOKEN` | set by connecting `aarvion-backups-prod` (prefix `BACKUP_BLOB`, Production only) |

Must stay **unset** in Production: `ALLOW_MOCKS_IN_PROD_BUILD`, `ONLINE_PAYMENTS_PREVIEW`,
`FAKE_PAYMENTS_SECRET`, `NEXT_PUBLIC_VERCEL_BLOB_API_URL`, `VERCEL_BLOB_API_URL`, and any `DEBUG`
or `NEXT_PUBLIC_DEBUG` containing `blob`. `VERCEL_ENV` and `NODE_ENV` come from the platform.

**C. Each database, Preview first, then `aarvion_prod`** (step 3, from a checkout)

1. `pnpm db:indexes --check`, then `pnpm db:indexes`.
2. `pnpm seed`, then `pnpm catalogue:migrate --check` and the run (`--confirm-production` on
   `aarvion_prod`).
3. The three hand `dropIndex` commands from step 3, one at a time, only on databases that predate
   them.
4. `pnpm db:indexes --check` again: it must be clean.
5. The first admin: `pnpm -s staff grant … --confirm-production` (ideally two admins and the G13
   person; [manage-staff.md](manage-staff.md)).
6. If you use pharmacist accounts, each one's name and registration number: `pnpm -s staff profile`.

**D. Preview checks, before production** (step 6.2)

1. Exactly one `Content-Security-Policy` on `/admin`, with a new nonce per call:
   `curl -sI https://<preview>/admin | grep -ci '^content-security-policy'` prints `1`. If `2`,
   merge `fix/admin-csp-single-header` first.
2. `/admin-viewer/pdfjs/` answers 200 with the viewer CSP.
3. Real Safari on a Mac and an iPhone: the admin Rx viewer and the customer file view (G11;
   handoff rows 29 and 39).
4. Blob upload smoke: a photo, a one-page PDF and an 8 MiB scan; only private keys in the store; a
   public upload is refused; a second account gets 404 (handoff row 28).
5. Razorpay test mode: one paid order and one cancel with refund; the webhook delivered, then
   re-sent from the dashboard and answered `duplicate`; note every `securitypolicyviolation` in the
   console (the Checkout.js hosts and the netbanking `form-action` are still unverified).
6. Lighthouse on the Preview (budgets in [ci.md](../ci.md)).

**E. Legal, content and decisions** (G7–G10, G14)

1. **G7:** the licence number, GSTIN and customer care are on the site (D1). The owner
   confirmed on 2026-12-19 that Aarvion may sell these medicines at retail online.
2. **G8:** the privacy policy's storage and retention, and the terms' liability and governing law,
   are published on the owner's decisions of 2026-12-19 (D1). Counsel may review; a change of
   substance bumps `POLICY_VERSION`.
3. **G9:** the lawyer's view of what an erase keeps (orders, referenced prescriptions, audit rows
   for 8 years, closed requests for 180 days) and how long backups may keep erased data; whether a
   demoted pharmacist may be erased; that the daily retention job deletes an unused,
   reviewed prescription after 180 days; and what the data export must include (today
   it omits cancel reasons and notes, shipment, payment and refund dates, the Rx declaration and
   the consent history).
4. **G10 copy approvals** ([copy-approvals.md](../../owner/copy-approvals.md)), including the
   price-rule wording (handoff row 32), the bulk-enquiry decisions (row 36) and the courier-return
   and out-of-stock rules (row 41).
5. **G14** (not needed for launch): the GST invoice issuer and HSN codes.
6. Repo hygiene: decide on the Figma file key in `public/banners/*.json` (handoff "Deploy
   blockers" 8).

**F. Production deploy and smoke** (steps 5–8)

1. Merge to `main`. The build log shows no `vercel-build gate:` line and the function logs no
   `ProductionGateError`.
2. `pnpm smoke:prod https://<APP_URL host>` passes every check.
3. The manual smoke with the G13 phone and email (step 6.3).
4. For a week afterwards, watch OTP volume, 429s and the alerts from A9.
5. Know the rollback: Promote the previous deployment (step 8).
