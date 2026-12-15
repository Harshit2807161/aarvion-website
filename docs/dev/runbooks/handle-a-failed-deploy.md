# Runbook: handle a failed deploy

Part of the production deploy: [deploy-to-production.md](deploy-to-production.md) links here for
its rollback step. Nothing has been deployed yet, so the Vercel steps are **not verified here**;
refine this page after the first real incident.

## 1. Find which kind of failure

| Signal | Likely cause | Fix |
| --- | --- | --- |
| The Vercel build fails at `next build` | the same failure as the CI `build` job | reproduce with `pnpm build` locally; fix in a PR |
| Build fails with `CatalogueEmptyError` | the build-time database for that scope is empty or unreachable | seed it (`pnpm db:indexes && pnpm seed` with that scope's env); check Atlas network access for Vercel builds |
| `/api/health` 503 `"db":"misconfigured"` | an env var is invalid; the function log names the key (never the value) | fix the variable in that Vercel scope, redeploy |
| `/api/health` 503 `"db":"unconfigured"` | `MONGODB_URI` missing in a production-like runtime | set it in that scope |
| `/api/health` 503 `"db":"down"` | the database did not answer within 3.5 s | Atlas status, network access, credentials |
| 500 with "Mock providers are not allowed in production" in the log | a provider variable is still `mock`, `fake` or `memory` in Production, or the scope points at `aarvion_prod` | set real providers; never set `ALLOW_MOCKS_IN_PROD_BUILD` in Production |
| 500 with "The Resend test sender is not allowed in production" | `EMAIL_FROM` is an `@resend.dev` address in Production | verify the domain in Resend, set `EMAIL_FROM` on it ([deploy.md](../deploy.md#sms-and-email-providers-owner-actions)), redeploy |
| `/dev/*` answers 404 on a preview | the preview is production-like: `ALLOW_MOCKS_IN_PROD_BUILD` missing in the Preview scope, or its DB is `aarvion_prod` | fix the Preview scope; never point a preview at `aarvion_prod` |

Routes log error names only, so a log line says `EnvError` or `MongoServerSelectionError`, not
details. That is deliberate.

## If the scripted smoke fails

`pnpm smoke:prod https://<host>` ([deploy-to-production.md](deploy-to-production.md#6-smoke))
prints one `FAIL` line per check. Header lines show `expected [...] received [...]`; the script
never prints a cookie, body or secret.

| Check | Means | Roll back? |
| --- | --- | --- |
| `/api/health` | the app or database is down or misconfigured (see the table above) | Yes if production is serving errors; else fix the env and redeploy |
| `page <path>` not 200 (a 5xx, or a request that timed out) | a start page is broken | Yes for a 5xx on `/`, a product or the cart; triage a lone legal or category page |
| `headers <class>` | a header differs from `src/config/security-headers.ts` | Triage first. A missing CSP or `X-Frame-Options` on `store` or `admin` is a roll-back. `strict-transport-security` differing only on a `*.vercel.app` host is Vercel's own value: compare received with `max-age=63072000; includeSubDomains`, and if it only adds `preload`, accept it (any other difference, including a shorter `max-age`, is a roll-back) until the custom domain (G1) is attached, where it must match exactly |
| `/robots.txt`, `/sitemap.xml` | wrong host (usually `APP_URL` unset or wrong, or you smoked the `*.vercel.app` URL while `APP_URL` is another host) | Fix `APP_URL` and redeploy; roll back only if a `localhost` URL is live |
| `product metadata` | JSON-LD or `og:image` or `og:title` missing, not https, or on another host | Triage (shared links look wrong); `APP_URL` as above |
| `/dev/outbox` | a dev route answers 200: **mocks are on in production** | Roll back now, then check `ALLOW_MOCKS_IN_PROD_BUILD` and `MONGODB_DB` |
| `/api/admin/me is 401`, `/api/auth/me is 401` | an auth route answers without a cookie | Roll back now |
| `no x-powered-by` | the framework header is back | Triage |

## 2. Restore service

- Roll back: in Vercel, Deployments, **Promote** the last good production deployment (not verified
  here). This needs no code change; confirm with `pnpm smoke:prod https://<host>`.
- Then fix forward on a `fix/` branch through the normal gate. To undo a merged PR, open a revert
  PR (`git revert <squash sha>` on a new branch). **Never force-push or reset `main`.**
- Indexes are never changed in place: a changed index gets a new name, and the old one is
  dropped only in a later release ([docs/decisions/db.md](../../decisions/db.md)).

## 3. Record it

- CHANGELOG → Fixed: `- <what broke and the fix> (#<pr>).`
- If a rule or setting changed, add a ruling to `docs/decisions/rulings.md`.
- Update this runbook with what actually happened.
