# Testing

Every PR adds or updates tests in the same PR. Write the failing test first where practical,
watch it fail, then make it pass.

## Projects

Configured in `vitest.config.ts` (Vitest 5) and `playwright.config.ts` (Playwright 1.65).

| Project | Environment | Files | Command |
| --- | --- | --- | --- |
| `unit` | Node | `src/**/*.test.ts`, `scripts/**/*.test.ts` | `pnpm test:unit` |
| `ui` | happy-dom, React plugin, `tests/helpers/ui-setup.ts` | `src/**/*.test.tsx` | `pnpm test:unit` (runs `unit` and `ui`) |
| `int` | Node + in-memory Mongo replica set; `tests/helpers/next-mocks.ts` mocks `connection()` and `next/cache` | `tests/int/**/*.test.ts` | `pnpm test:int` |
| e2e | Chromium against the production build | `e2e/*.spec.ts` | `pnpm test:e2e` |

- **Every test file belongs to exactly one project:** `scripts/vitest-projects.test.ts` globs
  `{src,scripts,tests}/**/*.test.{ts,tsx}` and fails on a file no project (or two) would run. A
  `.ts` test is `unit`, a `.tsx` test is `ui`, and `tests/int/` is `int`.
- `ui` runs with `@vitejs/plugin-react` and `tests/helpers/ui-setup.ts`: jest-dom matchers,
  Testing Library `cleanup`, and a mocked `next/navigation` whose state tests set through
  `tests/helpers/navigation-mocks.ts` (`mockPathname`, `mockSearchParams`, `routerSpies`; plain
  objects, since Vitest 5 rejects exported `vi.hoisted` values). `src/components/ui-project.test.tsx`
  proves the setup works.
- Server unit tests must run in Node, not happy-dom (`src/server/runtime.test.ts` checks this):
  happy-dom swaps in browser `fetch`, `Request`, `Response` and `URL`.

When to run what: `unit` on every change; `int` for anything touching the database, a route,
auth or a script that talks to Mongo; e2e for routes, auth flows, pages and budgets. CI runs all
of them on every PR.

Focused runs:

```sh
pnpm exec vitest run --project unit src/server/catalogue
pnpm exec vitest run --project int tests/int/sessions.test.ts
pnpm exec playwright test e2e/auth.spec.ts
```

## Unit tests

- Put `foo.test.ts` next to `foo.ts` (under `src/`), or next to the script in `scripts/`.
- Keep them pure: pass `now` explicitly; never depend on the wall clock.
- Env: `vi.stubEnv("OTP_PEPPER", "x".repeat(64))` then `resetEnvForTests()`; undo with
  `vi.unstubAllEnvs()` and another `resetEnvForTests()`.
- Providers and clock: `setDepsForTests({ now: () => T, sms: … })`, and `resetDepsForTests()` in
  `afterEach`/`afterAll`. To fail a delivery and keep a fake clock, override `sms` and later set
  it back with `setDepsForTests({ sms: mockSms })` (`resetDepsForTests` also drops the clock).
- Date logic: test the exact boundary (for example exactly 5:00 for an OTP, exactly 6 months for
  an Rx) on both sides. `prescriptions/validity.carries.test.ts` also runs the validity maths
  under a non-UTC `TZ`.

## Integration tests

Each `tests/int/*.test.ts` file starts its own one-member `MongoMemoryReplSet`.

```ts
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";            // when the test needs unique or TTL indexes
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

beforeAll(async () => {
  await startMemoryReplSet();                    // sets MONGODB_URI and resets env
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(stopMemoryReplSet);
beforeEach(() => clearCollections("sessions"));
```

Helpers in `tests/helpers/`:

| Helper | Use |
| --- | --- |
| `mongo.ts` | `startMemoryReplSet`, `stopMemoryReplSet`, `clearCollections(...names)` |
| `global-setup.ts` | downloads the mongod binary once before parallel files start |
| `clock.ts` | `installClock(iso)` → `{ now, advance(ms) }`, installed as `deps.now` |
| `http.ts` | `jsonPost(path, body, { origin, ip, cookie, contentType })`, `bytesPut(path, bytes, { origin, cookie, ip })` (a raw `application/octet-stream` PUT), `getReq`, `sessionTokenFrom(res)`, `TEST_ORIGIN` |
| `rx-fixtures.ts` | prescription files built in code: `jpegWithExif`, `png`, `animatedWebp`, `pixelBombPng`, `jpegWithTrailer`, `htmlAsJpgName`, `pdf({ pages, extra, encrypt })`, `padPdf`. The only binaries are the small PDFs in `tests/fixtures/rx/` (about 1 to 2 KB each): `annot-objstm-*` (JavaScript in an annotation inside an object stream, hidden by a trick), `viewer-*` (pdf-lib parses differently from a viewer; `viewer-root-confusion` is the documented residual and is accepted), `25-untyped-leaves-*` and a legitimate `legit-openaction-destination` |
| `rx-routes.ts` | `setupRxRouteHarness()` (the `rx-upload.ts` harness plus a clock at 10:00 UTC, clean users and sessions, and a console spy that fails a test whose routes logged the patient name), `json(res)`, `ctx(id)`, `stageReq(cookie)`, `putReq(id, bytes, opts)`, `stagedViaRoutes(cookie, bytes)` |
| `rx-list-item.ts` | `rxListItem(extra?)`: one customer prescription row (`RxListItem`) as `GET /api/prescriptions` returns it, for the upload client and form tests |
| `session.ts` | `signedIn({ role?, phone? })` → `{ user, cookie }`: a real user (through `findOrCreateUserByIdentifier`) and session, with a staff role set before the session when asked; install the clock first |
| `staff.ts` | `seedStaff(role, { regNo?, status? })` → `{ user, cookie }`: inserts a staff user with a staff profile (`regNo` defaults to one for a pharmacist, null otherwise; `status: "suspended"` stores the user suspended) and opens a real staff-kind session; install the clock first |
| `orders.ts` | `seedOrder(overrides?)`: inserts a valid COD `placed` order of the seeded `sacuwin-100` × 2 at the clock, with an approved Rx seeded for its user unless `rxId` is overridden; `seedRx(userId, overrides?)`: an approved Rx dated 30 days before the clock. Install the clock first |
| `cart.ts` | `seedGuest({ slug: qty })`: seeds the guest cart key (`aarv-cart-guest-v1`) in sessionStorage in its stored shape, before the cart store first reads it |
| `otp.ts` | `lastOtpCode(to)`, reading the mock outbox |
| `notify.ts` | `fakeFetch(...replies)` (a recording `fetch` for the SMS and email adapters: answers each request with the next `{ status, json }` or `{ reject }`); `NOTIFY_VARS` (valid vars for `AAR-2611-00042` with `APP_URL=https://x.test`; stub it); `seedNotification(now, overrides?)` (a raw `notifications` document, default a due `pending` SMS, for staging any status, lease or attempt count) |
| `auth.ts` | `DEFAULT_SIGNUP`, the sign-up details every login test sends by default; an existing user ignores them |
| `claims.ts` | a re-export of `src/lib/claims.ts` (moved there so the admin write path screens staff-entered product copy with the same list; `claims_not_allowed`): `BANNED_CLAIMS`, `RX_UNIVERSAL_CLAIMS` and `findClaims(text, { allRx })`: every invented claim in rendered copy (licences, certifications, positive guarantees (a negated "we do not guarantee" passes), cure claims, ratings, reviews, counts, "bestseller", "trending", therapy-area words), plus copy saying every medicine needs a prescription [C25], skipped only with `allRx: true`, which a page passes only when it computed that from catalogue data. The review patterns are narrow because "Under review" is a real Rx status. It reads only the text given, so check `alt`, `aria-label` and metadata separately. The legal page tests use it now; each page or section task adds it to its tests as it lands |

- Call route handlers directly: `import { POST } from "@/app/api/auth/otp/send/route"` and
  `await POST(jsonPost("/api/auth/otp/send", body))`. Handlers read cookies from `req.headers`
  for this reason.
- Stub `OTP_PEPPER` in `beforeAll` in every file that sends or verifies a code.
- **Ports:** each Vitest worker uses a fixed block, `base + (VITEST_POOL_ID − 1) × 10`; on "port in
  use" it retries up to 3 times, 200 ports higher. The base comes from `intPortBase()`
  (`tests/helpers/mongo-ports.ts`): `INT_MONGO_PORT_BASE` if set, else 27100 when `CI` is set,
  else a slot (800 ports wide, between 27100 and 60000) picked by a hash of the repo root path.
  Each git worktree therefore gets its own range, so `pnpm test:int` can run in several worktrees
  at once. Before this (symptoms: `ECONNREFUSED`, or one suite clearing another's database) you
  had to run one at a time. Two worktrees can still hash to the same slot (about 1 in 41): set
  `INT_MONGO_PORT_BASE` in one of them.
- **The TTL monitor is off** (`ttlMonitorEnabled=false`), so expiry is never deleted for you:
  test it with a fake clock, with the expired document still present.
- `testTimeout` is 30 s and `hookTimeout` 180 s (replica set start-up).
- Scripts are tested by spawning them: `tests/int/db-indexes-script.test.ts` runs
  `pnpm db:indexes`, and `tests/int/seed.test.ts` runs `pnpm seed` (with `SEED_DATA_DIR` for the
  failure path). Spawn with `runPnpm` or `runCommand` (`tests/helpers/run-script.ts`: async,
  kills the process group after a timeout), **never `spawnSync`, `execSync` or `execFileSync`**
  in a file that starts a replica set; `tests/int/run-script.test.ts` fails if one does.
- **Former flake, fixed (#221):** `db-indexes-script` failed about 36 s into the job
  (`MongoServerSelectionError: Server selection timed out after 3000 ms`, or
  `MongoNetworkTimeoutError: connection 1 to 127.0.0.1:271x0 timed out`) and twice hung the
  `int` job for over an hour (#206, #215; the file never reported). Cause: mongodb-memory-server
  reads mongod's log from a pipe on the worker's event loop. `spawnSync` blocked that loop for
  both script runs, the pipe filled (64 KiB on Linux; one `db:indexes` run makes mongod log 30
  to 40 KiB), mongod blocked on a log write, and the script's server selection timed out, or a
  command sent before the stall waited for a reply forever (no socket timeout). A blocked loop
  also stops Vitest's 30 s test timeout from firing. Reproduced locally: six back-to-back
  `spawnSync` runs gave one hang and five selection timeouts; the same runs through `runPnpm`
  all passed. The job's `timeout-minutes: 15` is the backstop for any future hang.
- **Load-sensitive tests, fixed (`test/deflake-under-load`).** Four tests failed only on a
  loaded machine (reproduced beside a CPU hog: `log.test.ts` 3 of 15 runs, `reconcile.test.ts`
  4 of 6, the cart test once in 8). Rules that came out of it:
  - **Never assert a wall-clock bound from one run.** `log.test.ts` "bounded cost" takes the
    fastest of 7 runs (after a warm-up) against 150 ms. A quadratic redactor is slow on every
    run (638 ms to seconds), so the fastest run still exposes it, while a load spike only slows
    some runs.
  - **Seed in parallel when a test needs 50 or more documents.** Seeding one await at a time made
    `reconcile.test.ts` setup outlast the 30 s test timeout; use `many(n, make)` there.
  - **A product deadline is not what a race test proves.** `mutateCart` gives up after 25 attempts
    or 2 s (`DEADLINE_MS`). On a loaded machine 25 racing writers took 2.3 s and got
    `cart_conflict`. The two parallel-add tests in `cart-service.test.ts` lift the deadline
    (`limitOverride`) and keep the attempt cap, which is exactly enough for 25 writers.
  - **`userEvent` types with a per-key delay.** Component tests that type many characters use
    `userEvent.setup({ delay: null })` so the 5 s default timeout is not spent on idle waits.
    Use it in every file that types (`channel-row.test.tsx` timed out at 5 s in full-suite runs
    under load until it did), not only in the ones that already failed.
  - **Flush effects before dispatching a `window` or `document` event.** A component's listener is
    attached by a passive effect, which can run one commit after the DOM it rendered is visible
    (`findBy` and `waitFor` resolve on the DOM). `await act(async () => {})` first, then dispatch
    (`order-list.test.tsx` `wake`), or the event is lost on a loaded machine.
  - **Do not raise Testing Library's 1 s `asyncUtilTimeout` globally.** Tests that prove a toast
    went away rely on the window being shorter than the toast's own expiry; a longer default makes
    them pass vacuously. Wait for the thing that is actually missing instead.
  - **A mocked child that reports state to its parent does it in a layout effect**, so the state
    is in the same commit as the child (`rx-review.test.tsx`'s mocked `RxViewer`).
  - **Wait for the state you need, not for something the loading state also shows.** The order
    page's loading state has the same `h1` as the loaded page, so `order-detail.test.tsx`'s `show()`
    returned before a slow answer drew the order and a later `getByRole` found no button (H16). It
    now waits for `aria-busy` to clear, then flushes effects; its own test answers 50 ms late.
  - **Wait for the state the assertion measures.** `e2e/film.spec.ts` waited for `.film`, which
    an inline script adds before hydration, then measured the pinned act, whose height applies
    only with `.is-running` (added by the engine after hydration): on a slow runner it measured
    966 px (#525's first CI run, found by the flaky summary). It now waits for `is-running`; a
    test delays the JS chunks by 1.5 s to prove it.
  - **A real `sharp` decode or resize gets 20 s on its own test** (`file-check.test.ts`,
    `catalogue/photos.test.ts`): one took 5.6–6.5 s on a loaded machine against the 5 s default.
    Never raise the global timeout for it.
- **Flaky tests in CI are published, not hidden (H16 ruling).** CI keeps Playwright `retries: 1`,
  and `scripts/playwright-flaky-summary.ts` (a CI-only reporter in `playwright.config.ts`) appends
  every test that failed and then passed on its retry to the job summary, with its place and the
  first line of its first failure. The job stays green. Read the "E2E flaky tests" section of the
  `e2e` and `e2e-browsers` job summaries on every PR and triage each entry like a failure: find the
  cause, fix it at the cause, and record it here. The K+R "unidentified e2e failure" (logo preload
  suspected) never recurred and is closed as not reproduced; a flaky entry on the same spec
  reopens it.
- **Concurrency tests wait on the database, not on time.** To prove that a write outside a
  transaction waits for it, poll `$currentOp` until the write shows as in progress with
  `writeConflicts > 0` (`vi.waitFor`), and read the commit order back from a change stream opened
  (with `tryNext()`) before the writes: a transaction's changes carry its `lsid`. Never infer the
  order from a sleep or from which promise resolved first: the server can release two replies
  together, and which one the driver resolves first is a race. Example:
  `tests/int/order-transition-tx.test.ts`, "a revocation that arrives after the lock waits…".
- **Former flake, fixed:** that test slept 300 ms and pushed "committed" when `withTransaction`
  returned and "revoked" when the revocation's `updateOne` returned. Under CPU load (about 1 run in
  50 locally beside `pnpm test:int`, intermittently in CI) it saw `[before commit, revoked,
  committed]`: in a local trace the revocation's reply arrived 0.1 to 23 ms after the commit's, and a stalled event
  loop can resolve it first, while the server's order (change stream) was always lock, then
  revocation, with `attempts` 1.

## End-to-end tests

- `playwright.config.ts` builds and starts the app (`pnpm build && pnpm start`) on port 3100,
  with `MONGODB_DB=aarvion_e2e`, a random `OTP_PEPPER` per run and `ALLOW_MOCKS_IN_PROD_BUILD=1`.
  It reuses a server already on its port outside CI. `E2E_PORT` (default 3100) and `E2E_MONGODB_DB`
  (default `aarvion_e2e`) in the shell override the port and the database, for the server and for
  every spec that reads the database (`e2eDbName()` in `e2e/helpers/db.ts`), so a second checkout can
  run beside another one. It is deliberately not `MONGODB_DB`: a shell that exports that for `pnpm dev`
  must not become the target of specs that insert users and edit prices, and `e2eDbName()` throws
  for a name that does not end in `_e2e` (H16: `aarvion_e2e_prod` used to pass). Seed your own database first (`MONGODB_DB=aarvion_mine_e2e pnpm
  db:indexes && MONGODB_DB=aarvion_mine_e2e pnpm seed`, then run with `E2E_MONGODB_DB=aarvion_mine_e2e`). Files go to a disk store (`FILE_STORE=local`, `.data/e2e-files`, gitignored), so a spec can write bytes the upload check would refuse straight into the store the server reads (`admin-viewer.spec.ts`).
- When another agent holds port 3100, run on your own with `E2E_PORT=3147 E2E_MONGODB_DB=aarvion_mine_e2e
  pnpm test:e2e` (see above); specs must take the origin from `baseURL`, never `:3100` (every spec
  does, `e2e/auth.spec.ts` included) and the database name from `e2eDbName()`.
- The e2e server also gets `ONLINE_PAYMENTS_PREVIEW=1` (the Pay online option and the fake gateway at
  `/dev/pay`), and a `FAKE_PAYMENTS_SECRET` and a `CRON_SECRET` that `playwright.config.ts`
  generates at load (`randomBytes(32)`, never committed). The runner's `process.env.CRON_SECRET` is
  what specs send as the cron Bearer (`runNotifyCron` in `e2e/helpers/outbox.ts`); a value already
  in your shell wins, so when you reuse a server you started earlier, start it and the run with the
  same `CRON_SECRET`.
- A second server on `E2E_PORT` + 1 serves the same build with `SMS_PROVIDER=none`, for
  `e2e/sms-off.spec.ts` alone (the /login card and the code routes; static pages keep the build's
  SMS-on wording, so component tests cover those).
- It needs Mongo at `MONGODB_URI` (default: the local replica set):
  `pnpm db:up && MONGODB_DB=aarvion_e2e pnpm db:indexes && pnpm test:e2e` (not verified here).
- Write specs in `e2e/`. Send same-origin POSTs from the page (`page.evaluate(() => fetch(…))`)
  so the browser adds `Origin`; give each run a unique email and a random `x-real-ip` so the
  rate limits never collide; read codes from `/dev/outbox`.
- In CI a failed run uploads `playwright-report/` and `test-results/` as the `playwright-report`
  artifact for 7 days.
- `e2e/a11y.spec.ts` (H13) runs axe (`@axe-core/playwright`, tags `wcag2a`, `wcag2aa`, `wcag21a`,
  `wcag21aa`, `wcag22aa`) on every `START_PAGES` entry at 360x740 and 1440x900 and expects zero
  violations; it also checks the open sign-in dialog and the open cart drawer at both widths,
  that no start page is wider than 360 px (`document.documentElement.scrollWidth`) and that the
  `/login` code field is `autocomplete="one-time-code"`, `inputmode="numeric"` and takes a pasted
  code. A failure prints the rule id, impact and CSS target only. Never exclude a rule: fix the
  page. A page added to `START_PAGES` is checked automatically.
- `e2e/home.spec.ts` checks that no category tile's text or arrow sits on its packs at nine widths, and the hero banner: it rotates within 7 s with no console or page error
  (`collectConsoleErrors`), holds on hover, answers the keyboard, stays put under reduced motion,
  and is a scroll-snap row at 390px.
- `e2e/film.spec.ts` checks the scroll film: under motion at 1440 `#home` gets `film`, `#how` is
  over 2.9 viewports tall, `?p=3:0.5` activates step 2 and fills the perforation, `?p=4:0.3`
  shows the tiles, `?p=5:1` lands the copy and the logo; under reduced motion there is no `film`
  class, `#how` is under 1.2 viewports and nothing is hidden; scrolling top to bottom in both
  leaves `collectConsoleErrors` empty. `?p=` works only with motion on. With the JS chunks
  blocked (motion on), the tiles, the CTA and the logo are still at full opacity and the three
  ordering cards do not overlap.
  blocked (motion on), the tiles, the CTA and the logo are still at full opacity.
  leaves `collectConsoleErrors` empty. `?p=` works only with motion on.
- `e2e/budgets.spec.ts` holds the home budgets, with helpers in `e2e/helpers/perf.ts`: LCP under
  2.5 s at 390 (Slow 4G, 4x CPU) and 1440 with the LCP element being banner slide 1 (eager, an
  `img` under `banners`); slide 1's image at most 60 kB at 390; no request for slides 2 to 4
  before `load`; CLS under 0.1 at both widths with and without motion; the header logo as the
  only image preload (the `Link` response header) and exactly the three self-hosted fonts, none
  from Google, covering the rupee sign; the banner unchanged after 7 s under reduced motion; with JavaScript off at 390, cards 2 to 4 show a loaded picture. The JS total is the sum of the scripts' encoded body sizes from Resource Timing (never `content-length`, which Next omits when compressing), with a 50 kB floor so a measurement that reads nothing cannot pass. The
  first-load JS on `/` is a ratchet at 165,835 B gzipped (165,235 B measured on 2026-12-16 plus 600 B; the D14 C1 exception that had raised it to 174,400 B is recovered, the original 150 kB target was replaced by the ratchets, 2026-11-27). The product page has its own ratchet at 161,578 B (`PRODUCT_JS_BUDGET_BYTES`, 160,978 B measured plus 600 B; the O18 A exception is recovered). CI measures about 240 B above local builds. Each test logs its measured bytes and headroom. Lower both whenever a route shrinks, never raise them; the chunk-by-chunk audit is `docs/dev/performance.md`. Both first-load tests also fetch every script the page loaded (the list must not be empty, and each must answer 2xx) and fail if one holds `/api/account/` or `/account/addresses` (text only account code carries), and log the chunk list (`first-load chunks <route>`, also a test annotation). A temporary `ACCOUNT_ROUTES` import in the account pill made both fail. `src/components/account/account-isolation.test.ts` guards the imports: every specifier form (`from`, bare `import`, `import()`, `require`), and `rx-page.tsx` and `order-list.tsx` (which use the watch, which carries no such text) only from their loader or their `/account` page.
- `e2e/budgets.spec.ts` also holds the product page budgets at 390: first-load JS (the 161,578 B ratchet above, with the same floors; both first-load JS tests first warm the server with a visit in a fresh context, because the first request after `next start` can load an extra script), LCP the eager first gallery photo under 2.5 s, the photo served as AVIF, CLS under 0.1.
- `e2e/freshness.spec.ts` [P55] changes `mucohelp`'s (Respiratory care) MRP straight in the `aarvion_e2e` database
  (the admin editor does not exist yet; use it instead once it does), expires the cache through
  the dev-only `POST /dev/catalogue/revalidate`, and expects the product page (after proving it was cached) and the home rails to show the new
  MRP, % off and price, then restores the MRP. It needs Mongo reachable at `MONGODB_URI`, like the server.
- `e2e/anchors.spec.ts` checks that every `#x` or `/#x` link on `/` (skip link, banner, category
  bar, footer, rails, the header search form) and on the 404 page lands on an element, and that
  the ids in `PENDING_ANCHORS` (`src/config/routes.ts`) are still missing and still linked;
  delete an entry when its section is built.

## Guard tests (they enforce conventions)

| Test | Fails when |
| --- | --- |
| `src/server/notifications/notification-writers.test.ts` | a file other than `notifications/outbox.ts` in `src/` or `scripts/` names the `notifications` collection and calls a write method |
| `src/server/privacy/inventory.test.ts` | a collection (registered, or named in `src/server` by a `*_COLLECTION` constant, typed or not, in any quotes, or by a string literal passed to `.collection(...)`) has no `PERSONAL_DATA` entry, an entry names an unregistered collection (bar the listed exceptions), or a `ttl` entry disagrees with its index's `expireAfterSeconds` |
| `scripts/vercel-json.test.ts` | a `vercel.json` cron entry is added, removed or rescheduled without the pin (extend it for other keys, e.g. `regions`) |
| `scripts/deps-policy.test.ts` | also: `@axe-core/playwright` and `@lhci/cli` stop being exact pins; `pdfjs-dist` stops being an exact pin at or above 4.2.67 (6.5.438 was published 2026-11-01, 44 days before it was pinned), or any `src/` file imports it (it is copied and served, never bundled) |
| `scripts/copy-pdfjs.test.ts` (D16) | the copied build is the pinned `pdfjs-dist` (no `version.json`: the folder is public); the two plain-JS decoders and no `.wasm`; no `cmaps/`, no unminified build or source maps; a version below 4.2.67 is refused |
| `scripts/lighthouserc.test.ts` | the Lighthouse budgets, six URLs, SEO rule (warn on a Preview; error only on indexable URLs in `lighthouserc.production.json`) or blocked hosts change; a config gains an upload target, `extraHeaders`, a desktop preset or Chrome sandbox flags; `lighthouse-preview.yml` gains a secret, variable, permission, checkout or artifact; `lighthouse.yml` loses its gate before the secret, gains a cache, an artifact, an unpinned action, a checkout of the deployed commit, the secret in Chrome's step or an echo of it, or turns the sandbox off (rulings R18) |
| `scripts/lighthouse-target.test.ts` | the gate trusts a fork, an outside author, a deployment status not written by `vercel[bot]`, a non-Preview deployment, or a host that is not one label plus the pinned suffix, port, path, query or credentials |
| `scripts/lighthouse-bypass.test.ts` | the bypass script keeps the secret after reading it, sends it on more than the first Preview request, to another host or in a URL, or fetches the cookie more than once |
| `src/server/db/register-all.test.ts` | a module calls `registerIndexes` but `register-all.ts` does not import it |
| `src/components/shell/error-pages.test.tsx` | the 404, `error.tsx` (retry once, no message or stack shown or logged), `global-error.tsx` and `EmptyState` |
| `scripts/e2e-console.test.ts` | `isExpectedNotFound` in `e2e/helpers/console.ts`: only a 404 on the page's own URL or a pending route's `_rsc` prefetch is ignored (the test mocks `PENDING_ROUTES` with its own example route, so it holds when the real list is empty) |
| `src/proxy.test.ts` | `/dev/*` stops answering 404 when mocks are forbidden |
| `src/server/dev-routes.test.ts` | a route or page under `src/app/dev/` does not call `requireDevRoute()` |
| `src/server/deps.test.ts`, `providers/guard.test.ts` | mocks become reachable in a production-like runtime |
| `src/server/runtime.test.ts` | server unit tests run under a browser emulation |
| `scripts/sync-product-images.test.ts` | a photo or `products.json` changed without `pnpm images:sync` |
| `src/server/catalogue/pricing.test.ts` | a listed product's pack is under 30 tablets or holds a spare strip, or its price is not 70% of the pack's MRP rounded down |
| `tests/int/sale-unit-journey.test.ts` | a pack's price or strips differ between the product, cart, order, gateway, staff view and refund, or an order placed before packs is repriced |
| `src/lib/price-source.test.ts` | UI code under `src/app/**` or `src/components/**` reads `pricePaise`, does discount maths itself or states the old ₹20 rule |
| `src/components/server-imports.test.ts` | a non-test file under `src/components/**`, or under `src/lib/**` other than the server-only `catalogue/cached.ts` and `catalogue/errors.ts`, imports from `src/server/**` (by `@/server/…` or a relative path) other than `catalogue/pricing`, `catalogue/cart-totals`, `catalogue/search`, `catalogue/order`, `cart/rules`, `orders/rules`, `admin/permissions` or `admin/rules` without a statement-level `import type` / `export type` (an inline `import { type X }` does not count); it parses with the TypeScript compiler API and also catches side-effect imports, re-exports, `import()` and `require()`; it also fails if `admin/permissions` gains any runtime import or `admin/rules` one beyond zod, `orders/status`, `prescriptions/validity` and `notifications/rules` |
| `src/server/log-guard.test.ts` | a non-test `src/**` file (`.ts`, `.tsx`, `.js`, `.mjs` and kin) other than `src/server/log.ts` or a `"use client"` module uses `console` outside a comment: any call, `console["log"]`, `console.dir`, an alias (`const c = console`) or `globalThis.console`; or `eslint.config.mjs`'s `no-console` blocks drift from it (R8), including a ratchet block coming back (H7 emptied and deleted the ratchet) |
| `src/server/auth/cookie.test.ts` | the cookie `Max-Age` drifts from `SESSION_POLICY` |
| `pnpm check:rx-trace` (CI `build` job; `scripts/check-rx-trace.test.ts` tests its rules) | any of the five rx routes' `.nft.json` loses the top-level `node_modules/pdf-lib` link, the pdf-lib or sharp package, a hashed `.next/node_modules/sharp-<hash>` or `pdf-lib-<hash>` link, or the `pdf-worker.*.mjs` asset (e2e runs with the full `node_modules`, so it cannot catch this) |
| `scripts/pr-size.test.ts`, `tests/int/pr-size.test.ts` | the size counter or its excludes change |
| `scripts/vitest-projects.test.ts` | a test file matches no Vitest project, or more than one |
| `src/styles/tokens.test.ts` | `globals.css` drifts from the prototype's `tokens.css` or DESIGN.md colours |
| `src/styles/section-token.test.ts` | `--spacing-section` returns to `@theme` and Tailwind generates an `h-section` height that makes `.h-section` headings 144px tall |
| `scripts/subset-fonts.test.ts` | a font subset loses ASCII, typographic or ₹ glyphs, licence name IDs 13/14, its size budget or its axis range, or drifts from a fresh `pnpm fonts:subset` |
| `scripts/public-provenance.test.ts` | `public/foil/` or `public/banners/` gains or loses a file, any JSON file or generator detail is under `public/`, a `.json` sidecar in `assets/{foil,banners}/provenance/` is missing or wrong, a raster's pixels differ from its sidecar, or a banner is not 1792 × 588 / 840 × 472, not from `composite_store_banners.py`, or over 120 KB |
| `src/styles/css-hygiene.test.ts` | a selector repeats within one at-rule context, in one `src/styles/*.css` file or across two of them [C12]; only `base.css`'s listed group selectors (`.btn`, `.toast`, `.stamp`, …) may also appear in one other file, and that list must stay exact |
| `src/components/overlay/overlay.test.tsx` | the Overlay: dialog role and aria-modal, focus on open, focus trap, Escape and focus return, scrim click, scroll lock and aria-hidden siblings, variants, and the phone drag through the head |
| `e2e/styleguide.spec.ts` | also: at 390px a short drag or a tap on the overlay head leaves no running animation and the transform at identity |
| `src/components/overlay/use-drag-dismiss.test.tsx` | the drag hook: follows the finger, dismisses over the thresholds, snaps back otherwise, never removes `is-dragging` while open, ignores a second pointer and Close, skips the snap-back transition under reduced motion |
| `e2e/login.spec.ts` | `/login` by email against the seeded server: a new address goes Send → code (read from `/dev/outbox`) → profile → consent → Create → `/` with the `__Host-aarv_sid` cookie; after an API logout the same address signs in again (via Send a new code, past the 30 s cooldown) with no profile step; signed in, `/login?next=//evil.com` and `/.//evil.com` land on `/`; `?state=otp-locked` opens the locked demo where mocks are allowed, and the page is `noindex` with no `/dev/` link; on `/legal/terms` the header Sign in opens the dialog on the mobile field, Escape returns focus to the pill, then a new address signs up in it, the dialog closes, "Signed in as E2E" toasts and the pill reads "Your account"; at 390px the dialog is a bottom sheet (its bottom is the viewport's). Each run uses a fresh address and its own `x-real-ip` |
| `e2e/catalogue.spec.ts` | the product page (`/product/sacuwin-100`) loses its buy box, struck MRP and price, facts or eager LCP photo; the strength switcher stops landing on `/product/sacuwin-50`; `/product/nope` is not a 404 on the first hit or shows more than one `header` or `#q`; a product page loses its title or description; a product page loses its title, description, canonical link or single JSON-LD block; `/robots.txt` or `/sitemap.xml` stop behaving (disallow-all outside production, products listed, no login, dev or api); a home rail pocket name stops linking to its page |
| `e2e/catalogue.spec.ts` (category pages) | `/category/cardiology` (5 Add to cart buttons), `/category/urology` (coming soon), a hidden or unknown category (404 on the first request, one header and one `#q`), the home bento link |
| `e2e/rails-layout.spec.ts` (Chromium in `e2e`, plus Firefox and WebKit in `e2e-browsers`) | at 768 or 1280 px a home rail's row stops being at least as wide as its pockets (up to the room the page gives the strip): a pocket is an inline-size container, so without its `min-width` Safari and Firefox measure it as 0 and the fit-content strip shows only its padding; or "View all" moves at 1280 px when the arrows appear (its place with JavaScript off is the reference) |
| `tests/int/db-indexes.test.ts` | `findIndexDrift` stops reporting `missing`, `key_differs`, `options_differ` (TTL seconds, `unique`, `sparse`, partial filter; a partial filter's key order is not drift) or `unregistered` indexes, skipping `_id_` and, where mocks are forbidden, `dev_*`; or `pnpm db:indexes --check` stops exiting 1 on drift without writing (an empty database gets no collections) and 0 once the indexes match |
| `src/server/enquiries/rules.test.ts`, `tests/int/enquiries.test.ts` (B1) | `BulkEnquiryInput` stops normalising the phone (`+91`, spaces) and email, keeping line feeds, or refusing a control, zero-width or separator character or a value past its limits; the route stops answering 403 without Origin, 400 naming the refused field (`invalid_phone`, `invalid_email`, …) or `invalid_request`, the same 201 for a filled honeypot (nothing stored or queued), 429 on the sixth post an hour from one IP, storing every enquiry from one phone and email posted from many IPs, or storing the 21st enquiry of an hour with `notified: false` and no email; the outbox row stops holding only the enquiry id; the buyer gets no acknowledgement, more than one a day per address, one past the inbox cap, or one holding anything they typed but a plain first name (D1); the sender stops emailing `ENQUIRY_INBOX` (escaped, line breaks kept), the dev sink when unset with the mock, or skipping without an inbox or an enquiry; an enquiry email shows up in the staff list, dead count or resends; a log line holds a name, phone, email or request text |
| `tests/int/privacy-enquiries.test.ts` (B1) | an enquiry whose phone and email are both the account's verified ones stops being exported in full and deleted by the erase; a phone-only or email-only match stops being only counted (`enquiriesOtherNote`, no content) and having just that contact nulled by the erase; an unverified contact stops matching nothing; the export stops capping the account's own at `ENQUIRY_EXPORT_MAX` with the "N older enquiries not included" note (never a 409) |
| `tests/int/admin-enquiries.test.ts` (B1 part 2) | `GET /api/admin/enquiries` stops being 401 signed out and 403 for a pharmacist (no audit row), listing newest first for operations with `no-store` and one `enquiry.list` row of ids and counts, paging 50 with `after`, filtering by status, or 400 for a bad query; an enquiry's email state stops reading `not_sent` over the inbox cap, `sent`, or `failed` when its email died, went stale or lost its last lease; Mark handled stops bumping `rev` with one `enquiry.handled` row, answering 409 `stale` with the fresh row on a second try, or refusing a foreign Origin, a signed-out call, a pharmacist and a bad id or body |
| `src/components/admin/enquiries-panel.test.tsx`, `e2e/admin-enquiries.spec.ts` (B1 part 2) | the page stops closing to a role without `enquiries.read`, showing the buyer (tel and mailto links), the request's line breaks and the email state (with the hint for Failed and Not sent), paging and switching to Handled, wording a 403, 5xx, no answer and other refusal apart, sending the read `rev`, putting the fresh row in place on `stale`, or moving focus to the result; against the built server, signed out stops showing only the sign-in panel with a 401 API, operations stop finding an enquiry sent through the real form route, marking it handled and finding it under Handled with their name, or axe finds something in `#main` at 1440 or 390 (screenshots in the test's output folder) |
| `tests/int/enquiry-email-outcome.test.ts` (B1 part 2) | an enquiry's first email outcome stops standing (a later write overwrites "sent"), or a failing write-back stops the send run before the next message, or its log line holds an enquiry's details |
| `e2e/headers.spec.ts` (H2) | the built server stops sending, exactly once each, the common headers plus the class's CSP on any row of `ROUTE_ROWS` (`/`, a product, `/cart`, `/login`, a legal page, a 404, `/_next/image`, `/dev/outbox`, `/api/health`, and the admin and pdf.js-frame rows once `src/app/(admin)/admin` and `public/admin-viewer/pdf.html` exist) or on a prescription file (`sandbox; default-src 'none'; img-src 'self'`, `no-referrer`, `nosniff`, plus HSTS, Permissions-Policy, COOP and `X-Frame-Options`); `x-powered-by` appears; `/login` loads inside an iframe on another origin. Through `watchCspViolations` (`e2e/helpers/csp.ts`): home → Add → the pill's drawer → View cart → Checkout, and home → `a.sh-rx` → `/account/prescriptions` signed in, each with zero `securitypolicyviolation` events and no console errors; the first document's CSP lacks Razorpay's script host or the Blob upload host; a stubbed `checkout.razorpay.com/v1/checkout.js` and `api.razorpay.com` frame are blocked after a client navigation; and the positive control (a script and a frame from an unlisted host must be reported, so an empty list means something). Sign-in landing on `/checkout` runs (it skips only if `/checkout` returns to `PENDING_ROUTES`); the `/admin` row expects the per-request nonce CSP from `src/proxy.ts` and a new nonce each request, and skips until `src/app/(admin)/admin` exists; the fake Pay page's headers (`/dev/pay/<id>`, whose id exists only after placing a prepaid order) are checked in `e2e/checkout.spec.ts` with `expectHeaderSet` from `e2e/helpers/headers.ts` (the shared e2e server runs with `ONLINE_PAYMENTS_PREVIEW=1`), and the real Checkout.js's own requests are H16's. Add a route class by adding a row |
| `src/components/admin/boundary.test.ts` | no file under `src/` outside `src/components/admin/` and `src/app/(admin)/` imports `@/components/admin` or `@/app/(admin)` (absolute or relative, import, re-export, `import()`, `require()`), so admin code stays out of every storefront bundle |
| `src/components/admin/admin-shell.test.tsx`, `activity-channel.test.ts`, `src/app/(admin)/layout.test.tsx` | the shell (nav by capability and live page, current page, `useStaff`, the idle warning and its focus, the sign-out error alert), the cross-tab channel (BroadcastChannel and storage fallback) and the admin layout (metadata, per-request rendering, one live region) |
| `src/components/admin/idle-timer.test.ts`, `admin-gate.test.tsx`, `admin-api.test.ts` | the idle clock on a fake clock (warning at 28 min with 120,000 ms left, activity at 27 min postpones it, activity during the warning does not reset it, expiry at 30, a slept tab expires on the first tick); the gate (activity in another tab postpones or closes the warning, a failed sign-out keeps the user signed in, 401 and 403 panels, `/login?next=` per path, a pharmacist sees Prescriptions and not Products, the signed-out event, warning, Stay signed in, expiry, no admin UI before `/me` says yes); `adminFetch` (never throws, 15 s timeout → `network`, 401 event) |
| `e2e/admin-viewer.spec.ts` (D16; Chromium in `e2e`, plus Firefox and WebKit in `e2e-browsers`) | a pharmacist session opens three files on the real review page (`/admin/prescriptions/<id>`, `RxViewer` in it), whose frame is pushed far below the first screen by a constructed stylesheet (a browser withholds animation frames from an offscreen frame): `hostilePdf` (an `/OpenAction`, a JavaScript additional action, a document script, and per page a content square, a Link to a foreign host, a Launch link, a button Widget with a script action and a Square whose appearance stream alone is red; the test asserts both blue and red pixels, then clicks through the annotations and sees no navigation, popup, dialog or request outside `/admin-viewer/`), `ccittPdf` (an 8 x 8 CCITT G4 image that must come out black: it is blank if the plain-JS decoders are not wired) and `viewer-root-confusion.pdf`. `document.cookie` and `window.parent.document` throw in the frame, the frame CSP is the ruling's, no CSP console error; and `pdf.html` and the pdf.js module carry ACAO `*`, CORP, nosniff and `SAMEORIGIN`. The spec no longer plays the parent's half of the protocol (D17): it waits for the viewer's own "Drawing the pages…" to clear, then also asserts that every request stayed on the app's origin and that the parent made none but viewer assets once the pages were drawn. On WebKit there is no staff session (it refuses the Secure `__Host-` cookie on http://localhost), so the same real page is served and only its three staff API answers (`/api/admin/me`, the Rx view and its `/file`, with the same bytes) are given at the network edge by `page.route` |
| `src/components/admin/rx-viewer.test.tsx` (D16) | the frame's `sandbox` is exactly `allow-scripts` with no referrer; the bytes are posted once, transferred; a message from any other source or origin is ignored; no download control; a new `rxId` never shows the previous file (the frame remounts and gets only the new bytes); the drawing status, the "first N of M pages" line and the 30 s give-up; the 404 and 429 messages; an image's zoom (keys only inside the viewer), and its blob URL revoked on unmount (also when the response comes late) |
| `src/proxy.test.ts` (admin) | `/admin/*` gets a fresh-nonce CSP with `'strict-dynamic'` and no `'unsafe-inline'` on the response and the request, and the matcher covers `/admin` but not `/admin-viewer` |
| `e2e/admin-products.spec.ts` (D20) | against the built server, an admin session opens `/admin/products`: the table photos are 36 px and the two questions sit in the middle of the page, the Needs photo swap filter (counted from the table's own rows, also when none match), the hide question on the native `<dialog>` (Escape answers no, focus returns to the switch), the edit panel on the stable "Sacuwin 100" row (the real route refuses a claim and the panel names the field; Escape asks before discarding, a third Escape asks again), and a signed-out visit gets the sign-in panel. Apart from two Add product steps (an inactive product with a unique slug, with a photo and on the placeholder) it never saves: the e2e database is shared with the storefront specs |
| `e2e/admin.spec.ts` (D22; Chromium only: staff sessions need the Secure `__Host-` cookie, which WebKit refuses on http) | the staff paths through the real admin pages, each from a fresh customer on its own `x-real-ip` and fresh staff (`e2e/helpers/staff.ts`: a `users` document with the role, a `pharmacistRegNo` only for the pharmacist, signed in by the mock OTP; the pharmacist of the first spec through `/login?next=/admin` itself). A COD order: the pharmacist opens the Rx queue and the Rx (the image is drawn), is refused without the attestation, approves, and the report says "Confirmed AAR-…"; operations pack, ship ("Delhivery", AWB "2874 5510 3321") and deliver with cash; the customer's page says Delivered. A prepaid order paid on the fake gateway: an admin (no registration number) presses Reject ("Illegible or blurry"), the page names the order and the refund, and "Yes, reject" cancels it; the customer's page says why, offers a new upload and says "Refund in progress" or "Refunded". An admin changes `oloage-kt`'s MRP by about 2% in the edit panel and the product page shows the pack's new MRP and its price (30% off) after a reload; the MRP is put back in a `finally` through the same route (the catalogue is shared with the storefront specs); the product's `updatedAt` is not put back and each run leaves two `product.update` audit rows, which is harmless. "Needs photo swap" lists a seed product whose `imageSource` is not `aarvion` (a placeholder one if there is one) and not an `aarvion` one, read from `data/products.json`. Operations get "Your role cannot open prescriptions.", no table and 403 from `GET /api/admin/prescriptions` and a file. An admin opens all seven admin pages with no failed list. `/admin` signed in has `X-Robots-Tag: noindex, nofollow` and `<meta name="robots">` noindex. Every page of every spec has an empty `collectConsoleErrors` and no `securitypolicyviolation`. D24 visual pass: no admin page scrolls sideways at 390 px (wide tables scroll inside their own region). |
| `src/components/admin/zod-jitless.test.ts`, `src/components/zod-store-guard.test.ts`, `src/zod-probe-control.test.ts` (D22) | Zod 4 probes `new Function("")` when it builds its first object schema, and the browser reports the refused probe as a CSP violation (it did on `/admin/orders/<n>` and `/admin/products`). Admin: `admin-gate.tsx` imports `zod-jitless` first and every `@/server` module the admin client code imports then loads with no `Function` call. Store: no `@/server` module imported at run time by a `"use client"` file under `src/components` or `src/lib` builds an object schema (the store has no switch; one costs ~5 kB of first load), found by scanning, so a new client import of a schema module fails here. The control, in its own file because Zod caches the probe per worker, shows the probe fires without the switch. The scan starts at the files with the directive and follows their local imports (relative, `@/components`, `@/lib`) into helpers without it (H16); `tests/helpers/client-server-imports.test.ts` pins that |
| `e2e/admin-orders.spec.ts` (D18) | an operations session takes a COD order from placed to delivered with cash through the real list and detail pages and the real `POST .../actions` route, a stale order, a refused confirm while the Rx is not approved, and a real cancel with its note |
| `e2e/admin-queues.spec.ts` (D19) | signed out, `/admin/queues` shows only the sign-in panel under the admin CSP and `X-Robots-Tag`; an operations user (inserted with the staff role, signed in by OTP) sees all eight queue sections under the dashboard's ids and the Queues nav item, with no failed list and no CSP violation; and one action end to end: a COD order placed through checkout, set delivered in the store (its `updatedAt` far back, so it is among the 50 the section shows), is marked "Mark COD collected" → Confirm from `#codToCollect`, the section says "Cash recorded as collected.", reloads without the row, and the order holds `codCollectedAt` |
| `e2e/admin-shell.spec.ts` | against the built server, `/admin` answers a per-request nonce CSP (`'strict-dynamic'`, no `'unsafe-inline'`) and `X-Robots-Tag`, every script carries that nonce, the page hydrates with no violation and shows the sign-in panel (`/login?next=%2Fadmin`); a customer session gets "This account has no staff access." and no nav; an unknown `/admin/<path>` stays in the admin layout (`X-Robots-Tag`, 404 fallback in the body, status 200) and shows only the gate's sign-in panel (no store header or footer); `/admin/prescriptions` and `/admin/prescriptions/<id>` signed out show only the sign-in panel (no table, no heading, no viewer frame) and the three prescription APIs answer 401 with no patient data |
| `e2e/checkout.spec.ts` (O20) | against the built server with the fake gateway, a fresh shopper (API sign-in, cart from `POST /api/cart/items`) stops getting through address, prescription (a generated PNG uploaded in the form), payment and review to `/order/<number>` ("We’re checking your prescription") with the cart pill empty and no console error; a double click on Place order stops placing one order; Pay on `/dev/pay/<id>` stops giving "Paid online" and a `placed` order; Fail stops leaving "Waiting for your payment" with Pay now, which then completes, and the Review step shows the total; the fake gateway page answers 200 and carries its security headers once |
| `e2e/orders.spec.ts` (O20) | cancelling a placed COD order with a reason stops showing "Order cancelled", "Nothing was charged." and "Cancelled" in `/account/orders`; Re-order stops filling the cart with the same lines; another account opening `/order/<number>` stops seeing "We couldn’t find this order." (the 404 of `/api/orders/<number>` is the only console error allowed); a prepaid order cancelled before it was paid says "If a payment has already been taken" and "Payment not confirmed", never "Nothing was charged" or "to pay online" |
| `e2e/notifications.spec.ts` (N11) | an order stops sending "We have received your order AAR-…" (a link to `/order/AAR-`, no medicine name and no ₹) after `GET /api/cron/notify` with the Bearer (401 without), a cancel stops sending "Order AAR-… is cancelled", a further cron run stops adding nothing, and a verified phone stops getting the `order_placed` SMS in `/dev/outbox?to=+91…`. Also: the wrong Bearer is 401, and a message holds no patient name, address or medicine. Helpers in `e2e/helpers/outbox.ts` (`readOutbox`, `runNotifyCron`, `cronUntilDelivered`) and `e2e/helpers/checkout.ts` (`newShopper`, `seedCart`, `reachReview`, `placeOrder`, `placeCodOrder`, `pressOnFakeGateway`, `listOrders`) |
| `src/components/enquiry/bulk-enquiry-form.test.tsx`, `enquiry-input.test.ts`, `bulk-enquiry-loader.test.tsx` (B1) | page and server stop agreeing, in either direction, on a borderline email, name, phone or request; a field-named 400 stops marking and focusing that field; Send stops being disabled in the prerendered HTML; `?product=` stops starting the request with a known product (an unknown or missing one leaves it empty); the page's checks drift from `BulkEnquiryInput`; several errors stop giving one focused summary (no alerts), one error stops focusing its field with an alert that clears once fixed; the sent body, the product line and slug, the focused thank-you heading, the worded and focused refusals (429 with minutes, 400, network), or the hidden honeypot change |
| `e2e/bulk-orders.spec.ts` (B1) | a product page's "Buying in bulk?" stops opening `/bulk-orders?product=<slug>` with "Product: <name>" in the request, the form stops reaching the focused thank-you heading through the real route, or the cron stops delivering "New bulk-order enquiry: <slug>" to the dev sink (`bulk-enquiries@aarvion.test`) with the request; a console error or CSP violation; axe finds something at 390 or 1440 on the empty, invalid (four-problem summary focused) or sent form. `/bulk-orders` is also a start page (a11y, links, copy) |
| `e2e/rx-upload.spec.ts` | against the built server, a signed-in user's PNG or one-page PDF stops going staging, PUT, finalise (201, under review), list and file (200, `image/webp` or `application/pdf`, `nosniff`, sandbox CSP); the only test of the production PDF worker and its run-time `pdf-lib` import |
| `e2e/prescriptions.spec.ts` | `/account/prescriptions` stops showing "Sign in to upload a prescription" signed out; the page's Sign in stops opening the header dialog and landing back on the empty list; a 1200 × 1600 PNG (made by sharp) for "Asha Rao" stops reaching "Under review" through the real form; View stops being a 200 `image/webp` with `nosniff`; another shopper's same-origin `fetch` of that file stops being a 404; text bytes named `.jpg` stop getting the server's `unsupported` copy; after the session ends, Send's 401 → the dialog → sign-in stops returning focus to Send (R6 E-M1) and Send stops finishing the upload; a console error other than the 401, 409 (new address) and 422 it causes. The second sign-in waits out the 30 s OTP resend cooldown. Fresh addresses and `x-real-ip` per run |
| `e2e/account.spec.ts` (P11) | against the built server, a fresh shopper (API sign-in, `newShopper`): on `/account` a saved name stops surviving a reload, a phone added with the outbox code stops reading "Verified", Sign out under the rail stops landing on `/` with the session gone, or signing in with that phone stops showing the same name; on `/account/addresses` add two (the second as default), edit, set as default, Remove and Undo stops ending with two cards and exactly one "Default"; on `/account/privacy` the marketing switch stops surviving a reload, Download a copy stops giving a `download` named `aarvion-data-YYYY-MM-DD.json` whose JSON has `format: "aarvion-export-v1"`, or a confirmed deletion request stops showing the open status (also after a reload); with a second page in the same context (Review Focus 4 and the P7 to P9 privacy rule), a Sign out there stops leaving the first page (an uploaded prescription of "Asha Rao") with the sign-in panel and no "Asha Rao" once it is shown again; and, for the profile with its "Profile saved" toast, a Sign out there (shown again by `visibilitychange` alone) or another shopper signing in there (by `focus` alone) stops taking the page, the toast and the live-region text away. Those two tests install `page.clock` and pause it (`pauseAt`) before Save, so the toast's timer never runs on its own and only `dismissToast()` can remove it (the clock is the context's, so the second page shares it; a `runFor(100)` lets the live region write) (it would otherwise leave by itself after 4.6 s, inside the 15 s `expect` window); they assert the toast and the live text are present right before the tab is shown again, then gone after `clock.runFor(1_000)` (removing `dismissToast()` from `ProfilePage.onSignedOut` makes both fail); every rail link stops loading its section with `aria-current="page"` on its own entry only, or Back stops returning to the section before. Headless Chromium keeps every tab visible and focused, so `bringToFront` alone fires neither `visibilitychange` nor `focus`: the spec sends them (`showAgain`, both or one) after it, as a browser does. Console errors are collected, and none may appear but the cart's 401 on `/api/cart` when a tab whose session ended is shown again (checked by URL; the session endpoint never answers 401). `use-signed-out-watch.test.tsx` pins the other half: a `visibilitychange` while `visibilityState` is `hidden` asks nothing |
| `e2e/account-bfcache.spec.ts` (P12 I1, I1b) | Back after Sign out on a shared device, for `/account` (Sign out under the rail) and for an order page (a fresh COD order; the same log-out then full load of `/` that the rail's button does): Back stops showing the sign-in panel or message, or the data (the profile's name field, the order's delivery `address`) was still on the restored page once its `pageshow` had run. The test adds a `pageshow` listener with `page.evaluate` once the data shows, so it runs right after the page's own; it records in `sessionStorage` that the page really was a restore and whether the data was still there, and CDP's `Page.backForwardCacheNotUsed` reasons are printed if it was not restored. Playwright's default Chromium never restores from the back/forward cache (`--disable-back-forward-cache`, and its headless shell refuses the cache: `BackForwardCacheDisabledForDelegate`), so this file alone runs `channel: "chromium"` (the full build that `playwright install chromium` installs; never install with `--only-shell`) without that flag; those are worker options, hence a file of its own. A restore fires no `load`, so Back waits for `commit`. Only the cart's 401 on `/api/cart` and, for the order, the signed-out order read's 401 may reach the console. With the `pageshow` handler removed from `useSignedOutWatch`, the profile test fails; with the watch removed from `OrderDetail`, the order test fails |
| `e2e/cart.spec.ts` | three quick taps with each cart request held 800 ms, then Checkout from the drawer: the link waits busy and checkout opens with all 3 packs; on `/category/cardiology` Add becomes a stepper (data-qty, `.qty`), `#live` says "Sacuwin 100: 1 in cart" and the header pill reads "Cart, 1 pack"; the quantity survives a client navigation to the product page and a reload with no console errors; a cart already in `sessionStorage` hydrates into the stepper and pill on `/`; the 10-per-product limit is spoken through `#live` (the + is `aria-disabled`, so the click is forced). `/cart`: a stored guest cart is priced on first load with the `CartSync` chunk blocked (the page starts the quote itself); a guest's 2 packs show "Total payable ₹774" under the Rx group, sign-in by email through `/login?next=/cart` (code from `/dev/outbox`, fresh address and `x-real-ip`) merges them (`/api/cart` says qty 2, Checkout links to `/checkout`), a reload keeps them, the 390 px dock shows once the receipt scrolls away, and Remove gives the empty state with focus on its link; console errors are collected apart from the sign-up's own 409; with `/api/cart/quote` aborted, both stored lines are pending rows ("Price updating…", no ₹, no summary), and Remove on the first takes it out, moves focus to the next line's Remove and drops the pill to 1 pack (P4-M2); toasts sit 96px up while the dock shows; the header pill opens the cart drawer (no navigation) with one line and ₹387 at 1440, Escape returns focus to the pill, and at 390 the panel's bottom is the viewport's (a bottom sheet) |
| `e2e/copy.spec.ts` | any `START_PAGES` page (or a 404) has visible text, a title or a meta description that matches a banned claim (`findClaims`, `allRx: true`: licences, ratings, guarantees, counts, "therapy" or a Latin specialty name) |
| `e2e/links.spec.ts` | a same-origin link on `/`, a category page, `/contact`, `/login`, a `/legal/*` page, `/product/sacuwin-100`, `/cart`, `/checkout`, `/account/prescriptions`, `/account/orders`, `/account`, `/account/addresses` or `/account/privacy` does not return 200, or a `PENDING_ROUTES` path stops returning 404; add new pages to `START_PAGES` (`e2e/helpers/pages.ts`) as their tasks land (runs in CI against the seeded server) |
| `e2e/search.spec.ts` | the header search stops giving 3 options for "valsartan" on a policy page with Enter landing on `/product/sacuwin-50`; a strength chip stops narrowing; on `/` "mucohelp" stops scrolling its pocket into view and focusing Add to cart; Escape stops closing the list and then clearing the field; the quick-actions card stops focusing the search; the same at 390px; the listbox chunk is fetched again after a failed load (#245-M2: the first load aborted, then typing retries it and the 3 options show for the whole query) |
| `e2e/shell.spec.ts` | at any of 16 sizes, phones in landscape included, the header loses its Bulk orders link, or the link crowds the logo or Sign in, clips the search placeholder or has a tap area under 44 px; at 320 to 1440 px the licence number, the GSTIN or the email breaks over two lines or leaves the page; an unknown URL stops being a 404 inside the store chrome (announcement bar, header, category bar, footer with the drug licence and GSTIN, its contact column not overflowing at 390 px, exactly one `#live`) or logs a console error |
| `e2e/smoke.spec.ts` | the home h1 stops matching /Aarvion/, or `/api/health` is not `{ status: "ok", db: "ok" }` |
| `src/styles/overlay.test.ts` | the compiled `globals.css` carries the overlay rules, the Aarvion scrim (not `bg-black/50`) and the shadcn colour mapping |
| `scripts/deps-policy.test.ts` | a banned animation, carousel, toast or icon library (framer-motion, swiper, gsap, sonner, lucide-react, …) or an unlisted Radix package is added |

`src/server/route-config.test.ts` (#60) fails when a route file exports `dynamic`, `revalidate`
or `fetchCache`, or a GET does not start with `await connection()`.

## Last verified

2026-11-19 on macOS, at main `44a31ee` (#59): `pnpm test:unit` 35 files, 698 tests;
`pnpm test:int` 18 files, 141 tests
(Vitest prints a harmless warning that `vitest.config.ts` is ESM loaded as CommonJS). `pnpm
test:e2e` was not run here.
- Payment gateways: every `PaymentGateway` runs `runGatewayContract(name, setup)` from `tests/helpers/payment-contract.ts` (the fake in `tests/int/payments-fake.test.ts`; the Razorpay adapter in its own test).
