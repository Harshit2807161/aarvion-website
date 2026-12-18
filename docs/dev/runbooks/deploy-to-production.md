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
| G6 Razorpay live keys, webhook, `onlinePayments` flip | online payments only; COD launches without it |
| G7 licence numbers, pharmacist, grievance officer, GSTIN, customer care; legal sign-off on Schedule H | the production gate's `SITE_CONFIG` check |
| G8 privacy and terms facts approved | flipping `RETENTION_NOTICE_APPROVED` (step 2) |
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
- Keep `ALLOW_MOCKS_IN_PROD_BUILD` unset in Production. Never share a Blob store, a database or a
  secret between scopes.
- `NEXT_PUBLIC_VERCEL_BLOB_API_URL` and `VERCEL_BLOB_API_URL` stay **unset** in every scope: either
  moves the Blob upload host outside the CSP `connect-src` (R21).
- `FILE_STORE=blob` and `BLOB_READ_WRITE_TOKEN` (the Production store's) must be set **before any
  `pnpm privacy erase`**: against production it refuses without both
  (`file_store_required`), because the files are not reachable from a laptop otherwise.
- `RETENTION_NOTICE_APPROVED` (in `src/server/privacy/inventory.ts`, not an env var) stays
  `false` until owner gate **G8** approves the retention periods and a legal review of the
  privacy policy. While it is false the privacy page shows "To be added" for retention.
- Confirm the Vercel project runs `pnpm vercel-build` with no dashboard override, and that
  `check:rx-trace` stays a required CI check (handoff row 27).
- Confirm the project's region setting matches `vercel.json` (`"regions": ["bom1"]`).

## 3. Database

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
   - once D16 is merged (the viewer is not on `main` yet; skip until then and say so in the
     checklist), `/admin-viewer/pdfjs/` is served: `curl -sI https://<preview>/admin-viewer/pdfjs/pdf.worker.min.mjs`
     answers 200 with the viewer CSP and `X-Frame-Options: SAMEORIGIN` (file names are D16's;
     adjust if they changed).
   - **Real Safari** (macOS and an iPhone): sign in as staff, open a prescription in the viewer
     for a photo and a PDF; it must render, with no CSP violation in the console. Chromium and
     Firefox are not a substitute. (This is also handoff row 29, owner gate G11.)

3. **Manual smoke on production** (G13's team number and email):
   - a real OTP arrives by SMS and by email, and signs in;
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
will not go live until you **Promote** it too. Promote does not undo database changes: indexes are
only ever added (a changed index gets a new name), so an older deployment keeps working.

## Launch checklist

- [ ] Gates G1–G11 and G13 done (step 1); G6 only if online payments launch.
- [ ] Production env set in Vercel; the build log shows no `vercel-build gate:` line (steps 2, 5).
- [ ] `pnpm db:indexes --check` clean after the index drops, seed done, an active admin (steps 3, 4).
- [ ] Deployed from `main`; build gate green; `pnpm smoke:prod` all PASS (steps 5, 6).
- [ ] Preview checks: one CSP on admin, `/admin-viewer/pdfjs/` served (once D16 is merged), real Safari viewer (step 6).
- [ ] Manual smoke done; week-one watch on OTP volume and 429s scheduled.
- [ ] `RETENTION_NOTICE_APPROVED` still `false` unless G8 is signed off.
- [ ] KR8 M4: `CART_UI_STORAGE_KEY` and `forgetLegacy` removed (done in the PR that added this
      runbook: the pre-launch cart-key cleanup is no longer needed once nobody holds the key).
- [ ] CHANGELOG updated, [handoff.md](../../handoff.md) current, this runbook corrected.
