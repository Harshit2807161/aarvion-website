# Environments and mock providers

Mock SMS, email, payments and files (and the `/dev/outbox` page) exist so previews
work before DLT and gateway onboarding. A mock OTP is written to the `dev_outbox`
collection of whatever database `MONGODB_URI` and `MONGODB_DB` point at, so a
mock-enabled deploy on the production database would expose real customers.

## Rules

- `ALLOW_MOCKS_IN_PROD_BUILD=1` is set only for the e2e build (`playwright.config.ts`)
  and in the Vercel **Preview** scope. It is never set in Production, and never in
  Vercel's "All Environments" scope.
- Previews use a separate preview database (a different `MONGODB_DB`, or a separate
  Atlas project), never the production one. `MONGODB_URI` and `MONGODB_DB` are set
  per scope.
- Vercel Deployment Protection stays on for previews.
- `/api/health` treats a production build with the flag as non-production, so the
  e2e smoke can run without a database. Vercel production (`VERCEL_ENV=production`)
  always fails closed.

- `APP_URL` is required in every Vercel scope that serves customers (Production, and Preview
  if its sitemap should name the preview host). The canonical
  links, Open Graph URLs and product JSON-LD are built from it; unset, they point at
  `http://localhost:3000`, except in Production (`VERCEL_ENV=production`), where a missing or invalid
  value makes `getSiteEnv()` throw an `EnvError` so the build fails instead of shipping localhost
  URLs. `robots.txt` allows crawling only when `VERCEL_ENV=production`; the sitemap and its robots line are built from `APP_URL`.

## Build-time database (Cache Components)

Pages prerender from the catalogue at build time (`src/lib/catalogue/cached.ts`), so a build
reads Mongo. It fails closed: it never deploys an empty storefront.

- Every Vercel scope (Preview and Production) needs `MONGODB_URI` and `MONGODB_DB` available
  **at build time**, with the same values as at runtime.
- That database must be seeded: with the scope's `MONGODB_URI` and `MONGODB_DB` exported, run
  `pnpm db:indexes && pnpm seed` (insert-only, safe to re-run).
- Atlas network access must admit Vercel's build machines as well as its functions. Their IPs
  are not fixed, so this means access from anywhere with strong credentials, or a fixed-egress
  option such as Vercel Secure Compute.
- Failure modes, each a failed build (the live deploy stays up): no `MONGODB_URI` ("MONGODB_URI
  is not set"); an unreachable cluster (fails after the 3 s server-selection timeout); an empty
  catalogue (`CatalogueEmptyError` from `generateStaticParams`, naming `MONGODB_DB` and the seed
  command).
- CI: the `build` job seeds `aarvion_build`; the `e2e` job seeds `aarvion_e2e`.
- Freshness: catalogue writes call `revalidateCatalogue()` (`revalidateTag("catalogue",
  { expire: 0 })`), so the next request re-reads Mongo; `cacheLife("hours")` is a backstop.
  A new deploy starts with an empty cache. Three gaps:
  - **A direct database edit is not expired.** An MRP changed in mongosh or the Atlas UI calls
    nothing, and in Production `POST /dev/catalogue/revalidate` answers 404. The old price can
    show until the 1 h backstop (the first request after it may still get the old page while it
    refreshes) or until a redeploy. Until the phase D admin MRP editor exists (it calls
    `revalidateCatalogue()`), the procedure is: edit, then redeploy.
  - **The browser may keep a page for up to 5 minutes** (the `hours` profile's client `stale`
    time), even after a revalidation.
  - **Cart and checkout always reprice from Mongo**, never from the page, so a stale page never
    sets the charged price.

## Enforcement status

Enforced. `isMockForbidden()` refuses mocks, and dev-only routes 404, when any of these hold:

- `VERCEL_ENV=production`;
- a production build without `ALLOW_MOCKS_IN_PROD_BUILD=1`;
- `MONGODB_DB`, or the database in the `MONGODB_URI` path, equals `aarvion_prod` (case-insensitive).

File stores: `FILE_STORE=memory` and the dev disk store `FILE_STORE=local` are refused wherever
mocks are forbidden, and whenever `VERCEL_ENV` is set (Preview included), because they do not
persist across Vercel functions. The refusal happens on the first file access (an `EnvError`), not
when `getDeps()` builds, so a mis-set file store never takes login down with it (review R3, I1). Every Vercel scope uses `FILE_STORE=blob` with its own private store and
`BLOB_READ_WRITE_TOKEN` (Phase K+R plan, Task R3); `pnpm vercel-build` fails the build otherwise.

`PAYMENTS_PROVIDER` is `fake` (a mock), `razorpay` or `none`. `none` is not a mock: every gateway call throws `GatewayError("payments_disabled")`, so Production runs cash on delivery without a gateway. `razorpay` needs `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` (Vercel env and `.env.local` only; `.env.example` names them empty); `getDeps()` refuses a `rzp_test_` key only when `isMockForbidden()` and `SITE_CONFIG.onlinePayments` are both true.

The fake payment gateway (`PAYMENTS_PROVIDER=fake`) is a mock: `getDeps()` refuses it where mocks are forbidden, and `createFakePayments()` and its helpers check `isMockForbidden()` again. It keeps its state in `dev_fake_gateway` (24 h TTL) and signs with `FAKE_PAYMENTS_SECRET` (32+ characters, optional; unset gives a random key per process). The variable lives only in `.env.local`; `.env.example` names it empty.

`SMS_PROVIDER` is `mock`, `msg91` or `none`. `none` turns SMS off and is not a mock, so Production may launch with it (email sign-in only; see rulings.md, "SMS off"). `msg91` needs `MSG91_AUTH_KEY` (at least 16 characters; Vercel env and `.env.local` only, never committed), `MSG91_SENDER_ID` (the DLT header, `^[A-Z]{6}$`) and `MSG91_TEMPLATES` (one JSON object from logical template to MSG91 template id, keys only from `SMS_TEMPLATES`, each id 8-40 letters or digits, `otp` required); `.env.example` names them empty. A malformed value fails `getEnv()` naming the variable but never echoing it; a missing one fails `getDeps()` with an `EnvError` naming the first missing. A non-OTP template not yet in `MSG91_TEMPLATES` fails that send as permanent `no_template`.

`EMAIL_PROVIDER` is `mock` or `resend`. `resend` needs `RESEND_API_KEY` (`^re_[A-Za-z0-9_]{8,}$`; Vercel env and `.env.local` only, never committed) and `EMAIL_FROM` (`Name <local@domain>`), with an optional `EMAIL_REPLY_TO`; `.env.example` names them empty. Resend's test sender (an address at `resend.dev` or a subdomain) delivers only to the account owner, so it counts as a mock: where `isMockForbidden()` holds, `getDeps()` refuses it ("The Resend test sender is not allowed in production: verify a domain and set EMAIL_FROM"), and `assertSendable` refuses it, and any mock SMS or email provider, again at send time with `MockInProductionError`.

`CRON_SECRET` (the Bearer secret Vercel Cron sends to `/api/cron/*`) is optional and at least 32 characters; it is set per scope (Production and Preview each their own; never "All Environments") in Vercel env and `.env.local` only, and `.env.example` names it empty. It is parsed on its own (`getCronSecret()`), not in `getEnv()`, so a missing or short value makes only the cron routes answer 500 `server_misconfigured`; it never takes the store down.

Production therefore sets `MONGODB_DB=aarvion_prod`. Every dev-only route calls
`requireDevRoute()` (`src/server/dev-only.ts`), which calls `notFound()` when the guard refuses.

- `__Host-aarv_sid` requires `Secure`: on plain http it works on `http://localhost` in Chrome and Firefox, but not in Safari or on LAN or `*.test` hosts, so use `localhost` or https for local dev.
