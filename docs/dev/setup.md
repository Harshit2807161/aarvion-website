# Local setup

## Prerequisites

- **Node 24** (`.nvmrc`; `package.json` has `engines.node >=24`).
- **pnpm 12.10.1** (the `packageManager` field).
- **Docker** for the local MongoDB replica set. On macOS the project uses colima (`colima start`,
  not verified here).
- `openssl`, to generate `OTP_PEPPER`.

## First run

```sh
pnpm install
cp .env.example .env.local
# put a real pepper in .env.local:
#   OTP_PEPPER=<output of: openssl rand -hex 32>
pnpm db:up          # docker compose: mongo:8, replica set rs0 on localhost:27017 (not verified here)
pnpm db:indexes     # prints "<collection>: created …" or "up to date" per collection
                    # (`pnpm db:indexes --check` writes nothing and exits 1 if the database differs from the registry)
pnpm seed           # first run: "categories: 8 inserted, 0 existing" / "products: 11 inserted, 0 existing"
pnpm dev            # http://localhost:3000
curl -s http://localhost:3000/api/health   # {"status":"ok","version":"0.1.0","db":"ok"}
```

- `pnpm dev` (Next.js) loads `.env.local` itself. `db:indexes` and `seed` run through
  `tsx --env-file-if-exists=.env.local`; a variable already set in the shell wins over the file,
  so `MONGODB_DB=aarvion_e2e pnpm seed` targets the e2e database.
- `next dev` would insert a `<!-- BEGIN:nextjs-agent-rules -->` block into `AGENTS.md` when it
  detects an AI agent. `agentRules: false` in `next.config.ts` (Next 16.4+) turns that off and
  removes an existing block on the next run; if a block shows up in a diff anyway, revert it.
- `pnpm db:up` waits for the container healthcheck, which also runs `rs.initiate` the first time.
  Data persists in the `mongo-data` Docker volume. `pnpm db:down` stops the container and keeps
  the volume.
- The seed is **insert-only**: re-running it never changes existing documents. To apply a data
  change to a database that already has it, prefer a targeted `updateOne` (the runbooks give
  each one, and README "Reseeding after the category rename" gives the category one).
- Starting a database over is **only for the local docker database** (or a fresh one) with no
  admin edits, orders or carts you want to keep, and **never for Preview or Production**. One
  guarded command checks the name and drops only a local dev database (`aarvion` by default, or
  `aarvion_e2e`); anything else is refused. Then seed again (not verified here):

  ```sh
  # the positional argument is the database to drop: your MONGODB_DB (default aarvion)
  docker compose exec mongo mongosh --quiet aarvion --eval '
    if (["aarvion", "aarvion_e2e"].includes(db.getName())) printjson(db.dropDatabase());
    else print("refusing: " + db.getName() + " is not a local dev database");'
  pnpm db:indexes && pnpm seed
  ```

## Environment variables

`src/server/env.ts` is the only reader of `process.env`. It parses lazily with zod, treats an
empty string as unset, and throws `EnvError` naming the bad key on first use, never at import.
To add a variable: extend the schema in `env.ts`, add the name (no real value) to `.env.example`,
add a row below, and a line to the CHANGELOG.

| Name | Purpose | Required where | Example |
| --- | --- | --- | --- |
| `MONGODB_URI` | Mongo connection string | dev (for DB routes), e2e (defaults to the local replica set), Preview, Production; int tests set it themselves | `mongodb://localhost:27017/?replicaSet=rs0&directConnection=true` |
| `MONGODB_DB` | Database name; default `aarvion` | optional locally; e2e forces `aarvion_e2e`; **Production must be `aarvion_prod`**; Preview uses its own name | `aarvion` |
| `OTP_PEPPER` | HMAC secret mixed into stored OTP hashes; at least 32 characters | wherever OTP send or verify runs (dev, Preview, Production); the e2e build generates one per run | `openssl rand -hex 32` |
| `CRON_SECRET` | Bearer secret Vercel Cron sends to `/api/cron/*`; at least 32 characters | each deployed scope its own (see [deploy.md](deploy.md#cron-jobs)); locally only to call the cron by hand; unset or short, the cron answers 500 and does nothing | `openssl rand -hex 32` |
| `APP_URL` | Public base URL; its origin is accepted by `assertSameOrigin`, and order messages link to `<APP_URL>/order/<number>` | optional; set it in deployed scopes (it is also the `metadataBase` for Open Graph and icon URLs). Must be https wherever `isMockForbidden()` holds (`getDeps()` refuses otherwise); `http` is accepted only on `localhost`, `127.0.0.1` or `[::1]` outside production (dev, e2e) | `https://aarvion.example` |
| `VERCEL_ENV` | `production`, `preview` or `development` | set by Vercel only; `production` forbids mocks | empty locally |
| `ALLOW_MOCKS_IN_PROD_BUILD` | `1` lets a production build (`pnpm build && pnpm start`) use mocks | the e2e build and the Vercel Preview scope only; **never Production** | `1` |
| `SMS_PROVIDER` | `mock`, `msg91` or `none`; default `mock` | `msg91` (the MSG91 Flow adapter) needs the three `MSG91_*` variables below; `none` turns SMS off (email sign-in only, allowed in production); `mock` is refused in production | `mock` |
| `MSG91_AUTH_KEY` | MSG91 auth key, at least 16 characters | `SMS_PROVIDER=msg91`; Vercel env and `.env.local` only, never in a tracked file or a test | never commit it |
| `MSG91_SENDER_ID` | the DLT sender id (header), six capital letters (`^[A-Z]{6}$`) | `SMS_PROVIDER=msg91` | `AARVON` |
| `MSG91_TEMPLATES` | one JSON object from logical template (`otp`, `order_placed`, `rx_approved`, `rx_rejected`, `shipped`, `delivered`, `cancelled`, `refunded`, `out_of_stock`, `returned_to_sender`, `on_hold`) to MSG91 template id (8-40 letters or digits); `otp` required, the rest optional (a missing one fails that send as permanent `no_template`); a bad value fails `getEnv()` naming the variable, never echoing it ([runbook](runbooks/register-sms-templates.md)) | `SMS_PROVIDER=msg91` | `{"otp":"<id>","order_placed":"<id>"}` |
| `EMAIL_PROVIDER` | `mock` or `resend`; default `mock` | `resend` (the Resend adapter) needs `RESEND_API_KEY` and `EMAIL_FROM`; `mock`, and Resend's `resend.dev` test sender, are refused in production | `mock` |
| `RESEND_API_KEY` | Resend API key (`^re_[A-Za-z0-9_]{8,}$`) | `EMAIL_PROVIDER=resend`; Vercel env and `.env.local` only, never in a tracked file or a test | never commit it |
| `EMAIL_FROM` | the sender, `Name <local@domain>` (name at most 60 characters) on a Resend-verified domain; `onboarding@resend.dev` works outside production only (it delivers to the Resend account owner alone) | `EMAIL_PROVIDER=resend` | `Aarvion <orders@aarvion.in>` |
| `EMAIL_REPLY_TO` | optional reply-to address on every email | optional | `help@aarvion.in` |
| `ENQUIRY_INBOX` | the inbox that receives bulk-order enquiries (B1); unset with the mock email provider, they go to the dev outbox as `bulk-enquiries@aarvion.test` | production (the gate refuses it unset) | `bulk@aarvion.in`; Production uses `aarvionpharmaceuticals@gmail.com` |
| `PAYMENTS_PROVIDER` | `fake`, `razorpay` or `none`; default `fake` | `razorpay` needs the three keys below; `none` (every gateway call fails `payments_disabled`) is the production value until online payments go live; `fake` is a mock and is refused in production | `fake` |
| `RAZORPAY_KEY_ID` | Razorpay key id, `rzp_test_…` or `rzp_live_…` | `PAYMENTS_PROVIDER=razorpay`; a test key is refused only where mocks are forbidden and `SITE_CONFIG.onlinePayments` is true | `.env.local` only |
| `RAZORPAY_KEY_SECRET` | Key secret (API Basic auth and the checkout signature) | `PAYMENTS_PROVIDER=razorpay`; **test keys go in `.env.local` only** (Vercel env for deployed scopes), never in a tracked file or a test | never commit it |
| `RAZORPAY_WEBHOOK_SECRET` | Secret of the dashboard webhook; signs every webhook body | `PAYMENTS_PROVIDER=razorpay` | never commit it |

With `VERCEL_ENV=production` the [production gate](deploy.md#production-gates) refuses the build and
the boot when a variable here is missing or unsafe for production (mocks, test switches, a short
secret, a loopback `APP_URL`, a database other than `aarvion_prod`). It never runs locally, in CI
or on Previews; `VERCEL_ENV=production pnpm vercel-build` shows its list. `DEBUG` and
`NEXT_PUBLIC_DEBUG` must not contain `blob` there (the Blob SDK would log its requests).

**Razorpay dashboard (owner action 6):** turn on **automatic capture** (only a `captured` payment of the exact amount counts as paid). Add a webhook to `<APP_URL>/api/payments/webhook` with the events `payment.captured`, `payment.failed`, `order.paid`, `refund.processed` and `refund.failed`, and put its secret in `RAZORPAY_WEBHOOK_SECRET`. The route (`POST /api/payments/webhook`) verifies the signature over the raw body, handles each event id once (`webhook_events`) and answers 409 or 500 when Razorpay should retry.
| `ONLINE_PAYMENTS_PREVIEW` | `1` turns online payments on before `SITE_CONFIG.onlinePayments` does (`onlinePaymentsEnabled()` in `src/server/orders/payments-config.ts`); only the literal `1` is accepted | dev, e2e and the Vercel Preview scope, to exercise prepaid checkout; ignored wherever mocks are forbidden, and with `PAYMENTS_PROVIDER=none` | empty |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | the OAuth client for "Continue with Google"; both or neither (the env schema refuses one alone); the id ends in `.apps.googleusercontent.com` | only to try the real Google locally, with a separate local client whose redirect URI is `http://localhost:3000/api/auth/google/callback` ([runbook](runbooks/set-up-google-sign-in.md) step 8); Vercel and `.env.local` only, never commit the secret | empty |
| `GOOGLE_SIGN_IN_FAKE` | `1` offers the fake Google provider: sign-in goes to `/dev/google`, where you pick the email, name, verified flag and Workspace domain Google would return; only the literal `1` | dev, e2e and Preview; refused wherever mocks are forbidden | empty |
| `FAKE_PAYMENTS_SECRET` | HMAC key of the fake gateway, 32+ characters; unset gives a random key per process | set it only to share signatures between processes (a dev server and a test run); never in production | empty |
| `FILE_STORE` | `memory`, `local` or `blob`; default `memory` | `memory` for tests and e2e; `local` for `pnpm dev` when uploads should survive a restart; `blob` on every Vercel scope (memory and local are refused whenever `VERCEL_ENV` is set, and in production) | `memory` |
| `FILE_STORE_LOCAL_DIR` | Folder for `FILE_STORE=local`; default `.data/files` (gitignored) | `pnpm dev` with `FILE_STORE=local` | `.data/files` |
| `BLOB_READ_WRITE_TOKEN` | Read-write token of the private Vercel Blob store | `FILE_STORE=blob` (Preview, Production); Vercel sets it when a Blob store is connected to the project; checked by `pnpm vercel-build` and on the first file access | never commit it |
| `NODE_ENV` | Set by Next.js and Vitest | never set it by hand | |
| `SEED_DATA_DIR` | `pnpm seed` reads its JSON from this directory instead of `data/` | tests only | |
| `MONGOMS_DOWNLOAD_DIR` | Where mongodb-memory-server caches the mongod binary | the CI `int` job | `${{ runner.temp }}/mongodb-binaries` |
| `CI` | Playwright: forbid `.only`, one retry, GitHub reporter, no server reuse | the CI `e2e` job | `true` |

`.env.example` holds names and safe local defaults only. Never commit `.env.local` (`.env.*` is
gitignored).

## Dev pages (`/dev/*`)

`/dev/outbox`, `/dev/google` (the fake Google sign-in page, with `GOOGLE_SIGN_IN_FAKE=1`; it returns only to `APP_URL`'s own callback), `/dev/pay/<gatewayOrderId>?number=` (the fake gateway's test payment page: the
checkout sends a prepaid order there when the gateway key id is `"fake"`, and Pay or Fail stands in
for Razorpay) and `/dev/styleguide` (every base component on one screen; open it after changing
a component or `src/styles/*.css`) exist only where mocks are allowed. The styleguide's foil
pockets read the catalogue, so run `pnpm db:up && pnpm db:indexes && pnpm seed` first; without a
database that section shows a hint (and the server log the error name) and the rest still renders. Where `isMockForbidden()`
is true (production, or the production database) `src/proxy.ts` answers a real HTTP 404 for
every `/dev/*` request before anything renders; `requireDevRoute()` in each page or route is the
second guard. A new dev page needs both (the proxy already matches `/dev/:path*`) and
`export const instant = false` if it calls `connection()` first. `src/proxy.test.ts` covers the 404 (the e2e harness allows mocks, so a mocks-forbidden production
check is manual: `pnpm build && pnpm start`, then curl `/dev/styleguide` without the flag). Any component
that attaches an event handler must be a `"use client"` module; keep pure helpers out of it.

## The dev outbox (reading OTPs locally)

With the mock providers, an OTP is not sent anywhere: `mockSms` and `mockEmail` write it to the
`dev_outbox` collection (kept 24 h by a TTL index). Read it with the JSON route
`GET /dev/outbox?to=<identifier>`. Opened in a browser it is a page: the newest login code large, older messages below; with any other `Accept` it is JSON.

```sh
# send a code (mutations need a matching Origin and a JSON body)
curl -s -X POST http://localhost:3000/api/auth/otp/send \
  -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"channel":"email","identifier":"you@example.test"}'
# read it
curl -s 'http://localhost:3000/dev/outbox?to=you@example.test'
```

- To sign in through the UI, open `/login`, ask for a code, then read it here (the page itself never
  shows the outbox; its demo states, Task 42, appear only where `isMockForbidden()` is false).
- `to` is the **normalised** identifier: an email trimmed and lowercased, or a phone as
  `+91XXXXXXXXXX` (URL-encode the plus: `to=%2B91XXXXXXXXXX`). SMS messages carry the code in
  `payload.vars.code`; emails in `payload.text`.
- `/dev/*` answers 404 whenever `isMockForbidden()` holds: on Vercel Production, on a production
  build without `ALLOW_MOCKS_IN_PROD_BUILD=1`, or when the database is `aarvion_prod`. Under
  `pnpm dev` it works.
- Verify with `POST /api/auth/otp/verify` and `{"channel","identifier","code"}`. A first login
  also needs `"signup": {"name","adult":true,"termsPrivacy":true,"marketing"}`, stored as the
  new user's consent; without it the right code answers 409 `signup_required` and stays usable
  until its original expiry (a resend replaces it). The session
  cookie `__Host-aarv_sid` needs `Secure`: it works on `http://localhost` in Chrome and Firefox,
  but not in Safari, on LAN addresses or on `*.test` hosts. Use `localhost` or https.

## Common problems

| Symptom | Cause and fix |
| --- | --- |
| `/api/health` says `"db":"skipped"` | `MONGODB_URI` is unset (allowed outside production). Set it in `.env.local`. |
| `/api/health` 503 `"db":"down"` | Mongo is not reachable within 3.5 s. Run `pnpm db:up`; check port 27017. |
| 500 `server_misconfigured` | An env var is missing or invalid, usually `OTP_PEPPER`. The server log names the key. |
| 403 `bad_origin` | A POST without an `Origin` header, or with a different origin. |
| 415 `unsupported_media_type` | The body is not sent as `application/json`. |
| 429 `resend_cooldown` | A new code was asked for within 30 s. |
| 429 `rate_limited` | Send limit (20/h per IP, 3/10 min per identifier), verify limit (60/h per IP) or search limit (`GET /api/products`, 60/min per IP). Locally every request without `x-real-ip` shares the `unknown` IP bucket, search included. |
| `scripts/vitest-projects.test.ts` fails | A test file matches no Vitest project, or two. See [testing.md](testing.md). |
| Int tests fail with "port already in use" | Two int runs at once share the port blocks and retry; run one at a time. |
