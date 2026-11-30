# Architecture

## Principles

- **Rules live in `src/server/**`**, which is framework-free. The one exception is
  `src/server/dev-only.ts`, which imports `notFound` from `next/navigation` (ruling F15). Route
  handlers under `src/app/` stay thin: check the origin, parse with zod, call one service
  function, map the result.
- **Time is a parameter.** Domain and database functions take `now: Date`; a route reads
  `getDeps().now()` once per request. Expiry is decided in code from `now`, never left to the TTL
  monitor, so tests use a fake clock and never wait.
- **Writes that must land together run in one transaction** through `withTransaction`
  (`src/server/db/transaction.ts`: snapshot reads, majority writes), with `session` passed to every
  write, `appendAudit` included. An audit row that belongs to a change (a status change, a placed
  order, a captured payment) is written in that change's transaction, so a failed audit aborts it.
  An unknown commit result is rethrown, never retried by hand or compensated: read back first.
- **Writes that can race are one atomic single-document operation:** rate-limit counters, OTP
  attempts and single use, sessions, user find-or-create, the order counter. Nothing reads and
  then writes. A concurrent upsert that hits E11000 retries once.
- **External services sit behind interfaces** in a `deps` container, with mocks for dev and test
  that production refuses.
- **Env is lazy.** Importing any module never throws; the first call that needs a missing value
  throws `EnvError` naming the key.

## Folders

| Path | Holds |
| --- | --- |
| `src/app/` | routes: pages, layouts, route handlers and `globals.css` |
| `src/components/` | React components |
| `src/config/` | site facts and the route map |
| `src/fonts/` | committed font subsets |
| `src/lib/` | client-safe helpers: classes, formatting, catalogue display, cart |
| `src/proxy.ts` | the `/dev/*` 404 guard |
| `src/server/` | business logic (see Server modules) |
| `src/styles/` | ported prototype CSS and its tests |
| `components.json` | shadcn/ui config |
| `tests/` | integration tests and their helpers |
| `e2e/` | Playwright specs |
| `scripts/` | build, seed and asset tools |
| `data/` | seed data and generated image data |
| `public/` | served static assets |
| `assets/` | source photos, cutouts, logo masters and fonts |
| `design/prototype/` | the approved hi-fi prototype |

File-by-file detail is below, one file or subfolder per line, sorted alphabetically. When you
add or change a file, edit only its own bullet.

### src/app/

- `src/app/(store)/`: route group for customer pages (URLs unchanged):
  - `layout.tsx` wraps the page in `withStoreChrome()` (`src/components/shell/store-chrome.tsx`: `SkipLink`, `AnnounceBar`, `StoreHeader` (with `AccountPill` in its `account` slot and `CartPill` in its `cart` slot), `CartSyncLoader`, the `#cart-known` JSON data block (the cached catalogue's name and Rx flag per slug, never a price, read only by the lazy cart drawer), `CategoryBar` (live categories), the page, then the `StoreFooter` from the cached live categories), so **every build needs a seeded database**
  - `legal/privacy/page.tsx` and `legal/terms/page.tsx` are the privacy policy (`/legal/privacy`) and the terms of use (`/legal/terms`, whose payment section offers only cash on delivery, naming no online method, until `SITE_CONFIG.onlinePayments` is true), each a `LegalPage` whose copy may state only what `docs/requirements.md`, `PRODUCT.md`, the rulings and the code as built support, with unsupplied facts as `Pending` (bump `POLICY_VERSION` when a policy changes in substance)
  - `legal/{returns-cancellation,shipping,prescription-policy,grievance}/page.tsx` and `contact/page.tsx` are `LegalPage` policies and the contact page (prepaid refund wording stays conditional, "If you paid online", until `SITE_CONFIG.onlinePayments` is true; the prescription page states the Schedule H and H1 rule and never says every medicine needs a prescription [C25]; the ₹5,000 COD cap is copy, not config).
  - `page.tsx` is the home: `main#home.home` (`.home`, the one root rule for the home's 1280px `--container-page` and `--space-sec`, is in `src/styles/quick-trust.css`), an sr-only h1, inside `FilmRoot` (the scroll film's root), then `HeroBanner`, `QuickActions`, `TrustStrip`, `CategoryBento`, `Rails`, `OrderingSteps`, `Faq` and `Close`; it is async (it reads `getCachedProducts()` and `getCachedCategories()` and builds `homeModel`)
  - `login/page.tsx` is `/login`: `main#main.auth-page` with the intro, the `.auth-card` holding `LoginFlow mode="page"` inside a Suspense boundary after `connection()` (so `?next=` and `allowDemo={!isMockForbidden()}` are decided per request, and client code never imports `src/server`), then `ul.auth-why`; `noindex`, `interactiveWidget: "resizes-content"`; CSS in `src/styles/auth.css`
  - `category/[slug]/page.tsx` is the category page: `generateStaticParams` from the cached categories, `notFound()` for a slug that is not live or coming soon, and `CategoryView` (`src/components/catalogue/category-view.tsx`) with the cached products of that category, the first pocket with `priority`; `ensureStatic = "navigation"` makes an unlisted slug wait for its static result, so a hidden or unknown slug answers 404 on its first request
  - `cart/page.tsx` is `/cart` (static, `robots: { index: false }`): `OperateShell` (back "Continue shopping" to `ROUTES.medicines`, title "Your cart") around `CartPageLoader`; from the cached catalogue it passes only the empty state's count (worded on the server with `countWord`) and each product's name and Rx flag for a line not priced yet, never a price
  - `account/prescriptions/page.tsx` is `/account/prescriptions` (static, `robots: { index: false }`): `OperateShell` (title "Prescriptions" and the 6-month validity sub, from `RX_PAGE_COPY`) around `RxPageLoader`; it reads no session or prescription on the server
  - `not-found.tsx` renders the shared `NotFoundBody` (`src/components/shell/not-found-body.tsx`) inside the layout's chrome, so a category or product 404 shows one header, one `#q` and one footer; the root `not-found.tsx` (URLs that match no route) wraps the same body in `withStoreChrome()`
  - Admin and staff routes go in a sibling group (for example `(admin)`) with no footer, as do `/dev/*` (their 404s come from the proxy and are bare).
  - the Operate *shell* (`OperateShell`) is a page component that customer cart, account and policy pages use inside `(store)`
- `src/app/(checkout)/`: route group for the checkout (URLs unchanged); the reduced header and the full footer, none of the store chrome:
  - `layout.tsx`: `SkipLink` (in its own leaf Suspense), `ReducedHeader`, the page, then `StoreFooter` with the live categories from the cached catalogue; no announcement line, category bar, search, account pill, cart pill or cart drawer
  - `layout.test.tsx`: the header, the order of the chrome and the single live region
- `src/app/api/auth/logout/route.ts`: `POST /api/auth/logout` (204, clears the cookie)
- `src/app/api/auth/me/route.ts`: `GET /api/auth/me` (re-issues a sliding customer cookie through `sessionRefreshHeaders`)
- `src/app/api/auth/otp/send/route.ts`: `POST /api/auth/otp/send`
- `src/app/api/auth/otp/verify/route.ts`: `POST /api/auth/otp/verify` (sets the session cookie; 409 `signup_required` for a new identifier without `signup`)
- `src/app/api/auth/session/route.ts`: `GET /api/auth/session` for the header: always 200 `{ user }` or `{ user: null }` (never 401), `no-store`, re-issues a sliding customer cookie
- `src/app/api/health/route.ts`: `GET /api/health`: version plus a DB ping
- `src/app/api/cart/route.ts`: `GET /api/cart`, the signed-in user's priced `CartView` (repriced from Mongo, retired lines pruned); 401 `unauthenticated`; `no-store`, and the sliding cookie is re-issued through `sessionRefreshHeaders`
- `src/app/api/cart/items/route.ts`: `POST /api/cart/items { slug, qty 1..10 }` adds packs; 200 `CartView`, 404 `{ error: "product_not_found", cart }`, 409 `{ error: "product_limit" | "order_limit", cart }`, 409 `cart_conflict`, 400 `invalid_request`; Origin check, then `requireUser`, then the `cart:user:<userIdHex>` limit (120 per 60 s, 429 `rate_limited` with `Retry-After`)
- `src/app/api/cart/items/[slug]/route.ts`: `PUT { qty 0..10 }` sets a line (0 removes) and `DELETE` removes one (an absent slug is still 200); the same responses and limit; a bad `[slug]` is 400
- `src/app/api/cart/merge/route.ts`: `POST /api/cart/merge { lines (max 20) }` folds the guest cart in at sign-in, idempotent; 200 `CartView & { trimmed }` where `removed` lists retired server lines and the guest slugs that were not purchasable, so the client can say what did not carry over; Origin, session and the per-user limit as above
- `src/app/api/cart/quote/route.ts`: `POST /api/cart/quote { lines }` needs no session and writes nothing, pricing a guest's lines from Mongo (non-purchasable slugs in `removed`; duplicate slugs and over 20 packs are cut by `capLines`); `cart-quote:ip:<bucket>` 60 per 60 s, 429 `rate_limited` with `Retry-After`
- `src/app/api/account/addresses/route.ts`: `GET /api/account/addresses` lists the caller's address book (`{ addresses }`, default first, then newest; 401 without a session; `no-store`). `POST` takes an `AddressInput` and answers 201 `{ address, addresses }`, 409 `address_limit` (10 stored), 400, 401, 403 (Origin), 429 (`account:user:<userIdHex>`, 60 an hour, with `Retry-After`); the sliding cookie is re-issued through `sessionRefreshHeaders` on every response after the session is read, error responses included (POST catches and maps its own errors for that); an address is personal data (DPDP) and is never logged
- `src/app/api/prescriptions/route.ts`: `GET /api/prescriptions` lists the caller's prescriptions (`{ items: RxListItem[] }`, newest first, at most 50; 401 without a session). `POST /api/prescriptions { stagingId, patientName, declaration: true }` finalises an upload through `finishRxUpload` with a fresh clock per request: 201 `{ rx }`; 200 `{ rx }` with the same record when this slot was already finalised (idempotent by `stagingId`, ruling R6-I1; nothing new is written); 400 `invalid_request`; 410 `upload_expired` (a slot that is gone, refused, expired or another user's, with no record of the caller's); 422 `{ error: "invalid_file", reason }` (an `RxFileError` or `file_missing`), 503 `busy` with `Retry-After: 5` (retryable, never a 4xx), 500 `upload_unconfirmed` (`retryAfterSec: 30` and `Retry-After: 30`) for an unknown commit result (the record may exist: a retry with the same `stagingId` returns it, or 410 if it never committed); Origin check first; `no-store`; only error names are logged
- `src/app/api/prescriptions/[id]/file/route.ts`: `GET` the owner's prescription file only (staff reads are phase D): `requireUser`, then `rx-file:user:<userIdHex>` 120 per hour (429 with `Retry-After`); a malformed id (not 24 lowercase hex), another user's record, a deleted record or a missing file are all the same 404 `not_found` with no audit row; `HEAD` is 405 (so no audit row is written for a response without bytes); a served file appends `rx.view` first and fails closed (500, no bytes) if that write fails; headers: `Content-Type` from the record, `Content-Length`, `Cache-Control: private, no-store`, `nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self'`, `Content-Disposition: inline; filename="prescription.<ext>"`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`
- `src/app/api/prescriptions/blob-token/route.ts`: `POST` is the `handleUpload` endpoint for `@vercel/blob/client` (404 unless `FILE_STORE=blob`; the SDK is imported on first use). A `blob.generate-client-token` needs the Origin check, a session and the caller's live slot id as `clientPayload`, and the pathname must equal that slot's key (else 403 `forbidden`); the token allows only that pathname, JPEG, PNG, WebP and PDF, 8 MiB, no random suffix, no overwrite, until the slot expires. A `blob.upload-completed` callback is signature-checked by the SDK (a bad signature is 403) and otherwise ignored, since finalising is the explicit `POST /api/prescriptions`
- `src/app/api/prescriptions/staging/route.ts`: `POST /api/prescriptions/staging` issues a single-use 15-minute slot (`startRxUpload`: IP then user limit, 429 `rate_limited` with `Retry-After`): 201 `{ stagingId, mode, pathname }`, where `direct` means PUT the bytes to the route below and `client-token` means upload to Blob at exactly `pathname`
- `src/app/api/prescriptions/staging/[id]/route.ts`: `PUT` the raw bytes for the caller's live slot (memory and local stores only; 404 under `FILE_STORE=blob`, and for a slot that is missing, expired or another user's); `readCappedBytes` at 8 MiB (413 `file_too_large`), an empty body 400 `invalid_file`, stored as `application/octet-stream` and checked only at finalise; a retried PUT of the same bytes is 204, different bytes 409 `already_uploaded`
- `src/app/api/checkout/route.ts`: `GET /api/checkout`, the signed-in user's `CheckoutView` from `getCheckout` with `onlineEnabled: onlinePaymentsEnabled()` (cart and its `cartRev`, addresses, saved and past Rx, COD options, `keyId` only while online payments are on); 401 `unauthenticated`; `no-store`; every response after the session is read, errors included, carries `sessionRefreshHeaders`
- `src/app/api/orders/route.ts`: `GET /api/orders` (`{ orders: OrderSummary[] }`, the user's orders newest first, 50 at most) and `POST /api/orders` (a `PlaceOrderInput`) places the order through `placeOrder` with a fresh `now` per request: Origin check, `requireUser`, `limitOrders(auth, "place", now)` (`orders-place:user:<userIdHex>`, 20 an hour, 429 `rate_limited` with `Retry-After`), then `readJson` (415, 400 `invalid_request`). 201 `{ order: OrderView, payment }`, 200 the same for a replay; `payment` is the `GatewayHandoff` of a prepaid `pending_payment` order, else null (a replay of a paid or cancelled order has none). A prepaid order is re-read and passed to `ensureGatewayOrder` on every call, so a replay whose order has no gateway order creates one; only a replay retries the gateway (a new order was just tried by `placeOrder`); a gateway failure is 503 `gateway_unavailable` with `Retry-After: 5` (the order exists; send the same body again; the retry counts toward the 20 an hour). Every `PlaceError` is 409 `{ error }`; `cart_changed` and `price_changed` add the fresh `cart` and its `cartRev`. The only amount read from the body is `expectedPayablePaise`, and only to compare. The `OrderView` loads the Rx with the owner in the filter (`orderViewFor`). Every response after the session is read carries `sessionRefreshHeaders`; logs hold error names only
- `src/app/api/orders/[number]/route.ts`: `GET /api/orders/[number]`, 200 `{ order: OrderView }` (the Rx read with the owner in the filter); a missing, malformed or another user's number is the same 404 `not_found`
- `src/app/api/orders/[number]/cancel/route.ts`: `POST /api/orders/[number]/cancel` (a `CancelBody`) through `cancelOrderByCustomer`: 200 `{ order }` (again for a repeat of the customer's own cancel), 409 `not_cancellable` (after packing, or cancelled by staff or the system) or `conflict`, 404, 400; Origin check, `limitOrders(auth, "mutate", now)`, `sessionRefreshHeaders`; the note is never logged
- `src/app/api/orders/[number]/reorder/route.ts`: `POST /api/orders/[number]/reorder` through `reorder`: 200 `CartView & { trimmed }` (`removed` lists retired products), 404; Origin check, the same shared limit, `sessionRefreshHeaders`
- `src/app/api/orders/[number]/pay/route.ts`: `POST /api/orders/[number]/pay` (no body), pay again for the user's own prepaid order still awaiting payment: Origin check, `requireUser`, `numberParam` (404), `limitOrders(auth, "mutate", now)` (`orders:user:<userIdHex>`, 60 an hour), then `ensureGatewayOrder` on a fresh `findOrderForUser` read. 200 `GatewayHandoff` `{ gatewayOrderId, amountPaise, keyId, number }` (the stored gateway order, or one created and linked now); 409 `not_payable` (not a prepaid `pending_payment` order, or `onlinePaymentsEnabled()` is false); 503 `gateway_unavailable` with `Retry-After: 5`; 404 `not_found` (another user's order too). Every response after the session is read carries `sessionRefreshHeaders`
- `src/app/api/payments/verify/route.ts`: `POST /api/payments/verify` (a `VerifyBody`), the Razorpay checkout's success callback, through `verifyCheckoutPayment` with a fresh `now` per request: Origin check, `requireUser`, `limitOrders(auth, "mutate", now)` (`orders:user:<userIdHex>`, 60 an hour), then `readJson` (415, 400 `invalid_request`). 200 `{ order: OrderView }` when the payment is applied now or was before, or is being refunded on a cancelled order; 400 `bad_signature`; 404 `not_found` (another user's order too); 409 `payment_not_captured`, `payment_mismatch` or `online_payments_disabled` (the gateway is switched off, not retryable); 503 `gateway_unavailable` with `Retry-After: 5`. A valid signature only triggers `capturePayment`'s fresh fetch, so the amount never comes from the body. Every response after the session is read carries `sessionRefreshHeaders`; logs hold ids and error names only, never the signature
- `src/app/api/payments/webhook/route.ts`: `POST /api/payments/webhook`, Razorpay's server-to-server webhook (no Origin check, no session, no rate limit): the raw body through `readCappedBytes` (64 KiB, 413 `payload_too_large`), decoded as strict UTF-8 keeping a leading BOM (`ignoreBOM: true`, so the HMAC covers exactly the bytes received) and checked with `verifyWebhookSignature(raw, x-razorpay-signature)` before any parse (400 `bad_signature`); nothing is stored for a refusal. The event id is `x-razorpay-event-id` (`^[A-Za-z0-9_-]{1,64}$`), else the SHA-256 hex of the body; `claimEvent` → 200 `{ ok: true, duplicate: true }` for a handled event, 409 `in_progress` while another delivery holds the claim; then `handleRazorpayEvent` and `finishEvent("done")` → 200 `{ ok: true }` (unknown events too); a signed but malformed event (not JSON, or `MalformedEventError`) → `finishEvent("rejected")` and 200 `{ ok: true, rejected: true }`, logged by event id, never retried (Razorpay disables a failing endpoint); any other thrown error → `finishEvent("failed")` and 500 `internal_error`, so Razorpay retries and takes the claim over. The event-id header is unsigned, so every handler must stay idempotent (ruling, O12 review m3). A fresh `now` per request; logs hold the event id and error names only, never the body, signature or other header values
- `src/app/api/products/route.ts`: `GET /api/products?q=&strength=` for the header search: `q` up to 64 characters (400 `query_too_long`), `strength` 1 to 6 digits (400 `invalid_strength`), 60 a minute per IP bucket on `search:ip:<bucket>` (429 `rate_limited` with `Retry-After`), reads `getCachedProducts()` (never the DB), filters with `matchesTokens` and `strengthTokens`, returns at most 20 `SearchResult`s (`src/lib/catalogue/search-result.ts`: `searchProducts` is the pure filter and holds `SEARCH_LIMIT`, `MAX_RESULTS`, `STRENGTH_RE`; a result is slug, name, salt, pack, mrpPaise, pricePaise, image; no composition array, `internalNotes` or `mrpSource`), `no-store`, and logs no query text
- `src/app/dev/outbox/route.ts`: `GET /dev/outbox?to=` (dev only)
- `src/app/dev/styleguide/page.tsx`: `/dev/styleguide` (dev only): every button variant, the Rx badge, tags, stamp and inline prices, the OTP field (`otp-demo.tsx`), the toast demo (`toast-demo.tsx`) the dialog / side sheet demo (`?overlay=dialog` or `side` opens one on load; read client-side in `overlay-demo.tsx`, never via page `searchParams`), the product facts and strength switcher (`#styleguide-facts`) and the foil pockets (`#styleguide-pockets`: every product from `getCachedProducts()` on print-field foil at the rail widths; it needs the seeded database; when the read fails it logs the error name and shows a hint) and the icon grid, for visual review
- `error.tsx` (page errors, client component, `retry` button, logs only the error name and digest)
- `global-error.tsx` (its own `<html>`, inline styles) show no chrome.
- `src/app/globals.css`: Tailwind 4 entry: the design tokens in `@theme`, copied verbatim from the prototype (Prettier-ignored), and the plain custom properties in `:root` (durations, z-layers, `--spacing-section` (kept out of `@theme`: a `--spacing-*` token there makes Tailwind emit an `h-section` height that overrides the `.h-section` heading class; use `var(--spacing-section)`), `--sticky-top`, the shadcn roles, and the foil material `--foil-body`, `--foil-print`, `--perforation` and `--perf-v` with `/foil/…` URLs into `public/foil/`, defined once here for the pockets, rails and the ordering steps)
- `src/app/layout.tsx`: root layout (`lang="en-IN"`, viewport, theme colour, `metadataBase` from `APP_URL`) around every route, with the `Toaster` and the page's one `LiveRegion` (exactly one may exist, so they live only here). Keep exactly one `<LiveRegion/>`, in the root layout
- `src/app/sitemap.ts` and `src/app/robots.ts`: `/sitemap.xml` lists absolute URLs for the home page, the live categories, every public product, the six policies and contact (never `/login`, `/dev`, `/api`, cart or account); `/robots.txt` allows crawling only when `VERCEL_ENV=production` (disallowing `/api/`, `/dev/` and `/login`, and naming the sitemap) and disallows everything elsewhere. Both use `getSiteEnv()` and `siteUrl()`, so production without a valid `APP_URL` fails the build
- The root `src/app/not-found.tsx` (URLs that match no route) sits outside `(store)` but calls `withStoreChrome()` itself, so a shopper who lands on a dead link still gets the search and the footer
- A `usePathname` caller in the store chrome is wrapped in its own Suspense with a static fallback (`SkipLink` falls back to the plain `<a class="skip" href="#main">`); never wrap layout children. `HeaderSearch` reads `window.location.pathname` at click instead of the hook, since a boundary delays its hydration.

### src/proxy.ts

- `src/proxy.ts`: answers a real HTTP 404 for every `/dev/*` request wherever `isMockForbidden()` is true, before anything renders

### src/components/

React components, added task by task. The folders below exist today:

- `auth/`:
  - `events.ts`: `SIGNED_IN_EVENT` (`aarv:signed-in`) and `announceSignedIn()`; fired by the dialog and the /login flow, both lazy, so the producers add nothing to a first load
  - `account-pill.tsx`: `AccountPill` (client, the header's `account` slot; one per page): a real `/login` link (`[data-account-pill]`, "Sign in") until `fetchSession()`, asked once the page is idle, says otherwise; signed in it is `[data-signed-in]` "Account" with the sand initial (first grapheme), `aria-label` "Your account", linking to `ROUTES.account`; one width either way (7.5rem, 44px at 880px and below); a plain click on Sign in opens `LoginDialog` (except on `/login` itself), a modified click keeps the link; `openLogin(next?, { returnFocusId? })` sends `LOGIN_EVENT` (`aarv:login`) on `window`, which the pill answers by opening the dialog (on close, focus returns to the element with `returnFocusId`, looked up then, else to the pill); no `usePathname`, so no Suspense
  - `api.ts` (`sendCode`, `verifyCode`, `fetchSession` over `/api/auth/otp/send`, `/api/auth/otp/verify` and `/api/auth/session`; nothing throws, and a transport failure, a 15 s timeout, a non-JSON or unexpected 2xx body or any other unexpected status maps to `network`, except a 400 on send (`invalid_identifier`) and a 400 or 413 on verify when a `signup` was sent (`signup_required`: the server refused the name); `verifyCode` trims the name; `fetchSession` exposes only `{ name }`; `SignupPayload` is pinned both ways to the server's `SignupInput` by a type-only import in `api.test.ts`; name validation stays server-side; nothing logs identifiers, codes or names) `fetchSessionState()` (its own module, `session-state.ts`, so its code stays out of the first-load chunk that `api.ts` is in) tells "nobody signed in" (`out`, only a 200 with no user) apart from "could not find out" (`unknown`), for callers that must not act on a failure.
  - `code-step.tsx`: `CodeStep` runs verify, resend ("Send a new code", busy copy while sending; the main button once a tries-lock may be replaced) and Change (back to the id step, focused); a short code says `incomplete`; at most one verify in flight (a ref plus `busy`) and a rejected code is never resent until it changes; network and daily locks count down live from `lockedUntil` via `liveCodeMessage`; messages are spoken through `announce()` and `.auth-alert` has no role, so a countdown never re-announces
  - `demo-states.ts`: `LOGIN_DEMO_STATES` (`otp-sent`, `otp-error`, `otp-locked`, `new-account`), `isLoginDemoState` and `demoLoginState(name, now)`, each state reached by driving the real `loginReducer` with fixture events (mobile `9876543210`, code `482913`); `LoginFlow` opens one from `?state=` (read in an effect) only when the page passes `allowDemo={!isMockForbidden()}`, so never in production
  - `load-login-dialog.ts`: `loadLoginDialog()`, the one dynamic import of the dialog, so the dialog and the whole login flow stay out of every page's first-load JS (and tests can count loads)
  - `login-copy.ts` (`LOGIN_COPY`, the whole login flow's customer copy; `mmss` and `waitText`, which print "a little while" for a missing wait, never NaN; `MAX_TRIES`, `RESEND_SEC` and `CODE_TTL_MS`, client copies pinned to the server's limits by the test; `nameRefused` is the server refusing the name, `nameInvalid` the client check)
  - `login-machine.ts`: the login state machine over steps id, code, profile and done: `loginReducer`, `initialLoginState`, `identifierOf` (post exactly this); `busy` is a guard, so a busy state ignores every event but results and `tick`, and an idle state ignores results; the UI runs the effects, calling `sendCode` and `verifyCode` while a state is `busy` (a resend is `resendStart`, then `sendCode`); `codeMessage(state, now)` is the code field's message, and `tick` lifts timed locks; when a code or profile state has `sessionCheck` true the UI calls `fetchSession()` and dispatches `sessionChecked`, because a verify that ended in `network` may still have signed in; `nameRefused` is the server refusing the name, `nameInvalid` the client check, `nameTooLong` a name over 80 characters; it re-exports `login-copy.ts`
  - `login-dialog.tsx`: `LoginDialog({ open, onOpenChange, next, onSignedIn, returnFocusTo })`, the login flow in an `Overlay` dialog (a bottom sheet below 640px) named "Sign in", with the mint swoosh as its head `mark`, that opens on the flow's identifier field and returns focus to `returnFocusTo`; after `DONE_MS` it closes and calls `onSignedIn` first (the header lives in the persistent layout), then `router.push`es `sanitizeNext(next)` when given or toasts "Signed in as <first name>"; closing during the done step skips the redirect and toast but still calls `onSignedIn`, once; in dialog mode the flow ignores the host page's `?next=`; opened by `AccountPill` Once it tells the header the shopper signed in it fires `SIGNED_IN_EVENT` on `window` (`announceSignedIn()`).
  - `login-flow.tsx`: `LoginFlow` (client, mounted by `/login` and `LoginDialog`; an optional `next` prop overrides `?next=`; `DONE_MS` = 900) drives `loginReducer` and renders the id step (the Mobile/Email `Segmented`, the field with its own `role="alert"` error, the busy Send; posts exactly `identifierOf(...)`) and the done step ("You’re signed in", focused, with `doneCheckout` when `next` starts with `/checkout`); the dialog gets `onDone` at once and the page `router.replace`s `sanitizeNext(next)` undecoded 900 ms later; a visitor already signed in skips the done step and goes at once; when the machine sets `sessionCheck` it calls `fetchSession()` and dispatches `sessionChecked` In page mode it fires `SIGNED_IN_EVENT` right before `router.replace`, because the layout (and the cart store) stays mounted across that soft navigation.
  - `phone.ts` (`normMobile` (strips one `+91`, `91` or `0` prefix, never truncates), `formatMobile`, `MOBILE_RE`, `EMAIL_RE`)
  - `profile-step.tsx`: `ProfileStep`, the sign-up step after a 409 `signup_required`: full name, the required 18+ and terms consents (the terms label links to `ROUTES.legal.terms` and `.privacy` in a new tab, so the held code is not lost, each with a visually hidden `LOGIN_COPY.newTab` "(opens in a new tab)") and the optional marketing one; it re-sends the held code with `signup`; two or more invalid fields show one focused `ErrorSummary` with `errorAlert={false}` on the fields, one keeps its own alert and takes focus; `nameRefused` and `nameTooLong` land on the name field; a 429 counts down live from `lockedUntil`
- `base/`: the icon set
  - `BrandMark`
  - `Button` (the only client module of the button family: `button.client.tsx`, re-exported from `button.tsx`; its busy handler needs a client component)
  - `ButtonLink` and `buttonClass` (server-safe, in `button.tsx` and `button-class.ts`)
  - `PriceInline`
  - `Rupees`
  - `RxBadge`
  - `StampPrice`
  - `StatusTag`
- `cart/`:
  - `CartControl` (Add to cart that becomes a stepper; if a server revert empties the line while focus is on the stepper, focus moves to Add; changes and limits are spoken only through `#live`; the count is a plain `<span>`, since `<output>` is an implicit live region)
  - `CartPill` (header cart link, count bumps on change; a plain primary click opens `CartDrawer` through `React.lazy`, loaded on the first open (not prefetched: the 28 B went to the busy feedback); the `import()` goes through cart-sync.tsx's re-export of `loadCartDrawer`, so first-load JS gains no chunk-list entry; a modified or non-primary click, or any click on /cart, follows the link; a failed chunk load goes to /cart; focus returns to the pill on close; while the chunk loads on the first click, the Suspense fallback `Opening` sets the pill's `aria-busy` (held pressed in header.css) and after 300 ms announces "Opening cart…")
  - `cart-known.ts`: `CART_KNOWN_ID` and `readKnown()`, the `#cart-known` JSON data block `withStoreChrome` renders for the drawer's rows not priced yet (empty when missing or unreadable)
  - `load-cart-drawer.ts`: `loadCartDrawer()`, the drawer's one `import()` (tests count the loads)
  - `cart-drawer.tsx`: `CartDrawer({ open, onOpenChange, returnFocusTo, known })` (client, lazy: never first-load): `Overlay variant="side"` (a bottom sheet below 640px) titled "Your cart" with "N packs", "Close cart"; `ul.lines.lines--compact` in cart order (`CartLineItem variant="compact"`, a compact `PendingLine` for a line not priced yet, named from the `known` prop, else from `#cart-known` (`readKnown()`), else by its slug), the foot with `CartSummary mini` (or "Updating totals…" before the first priced view), "View cart" and `CheckoutLink` (`checkSession` while the mode is unknown; a plain click closes the drawer first, so a guest's sign-in dialog does not stack on it, and that dialog returns focus to the cart pill); empty: `EmptyState`'s markup as `.empty.empty--compact` with an h3 (its own copy, so the first-load `EmptyState` does not grow; `cart-drawer.test.tsx` fails if the two drift apart) and "Browse medicines"; `CartLoading` while `useCartSession` says the cart may still be loading; `cartStore.price()` on every open; focus after Remove through `useRemoveFocus`; a route change closes it; opened by `CartPill`
  - `CartSyncLoader` (client, mounted by `withStoreChrome`: imports `CartSync` with `import()` on the first idle moment (`requestIdleCallback` with a 2 s timeout, or a 2 s timer where there is none) or on the first press or key, whichever comes first, so its code is not in the first-load JS; if the import fails it stays armed and retries on the next press, key, `online` or visibility event; it replaces `CartReconcile`)
  - `CartSync` (renders nothing; mounted lazily by `CartSyncLoader`: on mount it asks `fetchSessionState()`; signed in, it signs the store in (guest lines are merged into the server cart), a confirmed "nobody" leaves the guest cart and drops lines for slugs the catalogue no longer has (its own `dropUnsold` helper removes each through `dispatch`, ignoring an empty catalogue); on mount it also drops the old `aarv-cart-ui-v0` key itself (`forgetLegacy`, moved out of the first-load store), and "could not find out" changes nothing; it signs in again on `SIGNED_IN_EVENT`; every store issue is spoken through `#live`, with issues reported in the same moment joined into one message; when the tab becomes visible again, or the window gains focus or the network returns, a signed-in cart is reloaded (`cartStore.refresh()`), a session check that could not find out is asked once more, and so is a sign-in that failed in a way that may pass (`signIn()` resolves with `retry`; a 401 is not retried, and the failure, marked `signIn` on its `sync_failed` issue, is announced once per visit))
  - `CartLineItem` (`cart-line.tsx`, client; the cart page and drawer line `li.line[data-slug]` for a `PricedLine`: the well, the name with `RxBadge`, the composition, the pack, the struck MRP times qty, the price times qty and "₹X each" from `sellingPricePaise`; a `heading` prop (h2 to h4, default h3) for the name; a `line-stepper` group whose +/− dispatch the relative `inc`/`dec`, so a signed-in press lands on the server's quantity (the count is a plain `span`, never `<output>`) whose + stays focusable with `aria-disabled` at either cap and says why through `announce()`, and Remove (its text only in `full`; the trash glyph is drawn in the file so the first-load icon set does not grow); it adds no live region of its own and leaves focus after a removal to the list that owns it; lazy surfaces only)
  - `CartSummary` (`cart-summary.tsx`, no hooks; the receipt for server-priced `CartTotals`, `kind` full or mini; `updating` adds "Updating totals…" and dims the figures so stale totals never read as current; lazy surfaces only)
  - `cart-copy.ts`: `CART_COPY`, the cart line, summary and /cart page strings (verbatim from the prototype, the brief and the rulings except `summary.updating`, `page.loading`, `page.pricePending` and `page.qty`, which await owner approval, like the ruling's `page.otcHead`; `drawer.*` is the cart drawer's, verbatim from the prototype's `#cart-drawer`)
  - `cart-page.tsx`: `CartPage` (client, lazy: loaded by `CartPageLoader`): the /cart body, the prototype's `.cart-grid`: rows in cart order (a `CartLineItem` for each priced line, a `PendingLine` for the rest) in the Rx group and, only when it has lines, the non-Rx group; the `.cart-limit` note at 20 packs; the receipt (packs, `CartSummary full`, or `aria-busy` with "Updating totals…" and no totals before the first priced view; `CheckoutLink`; `ReceiptNotes`); the phone `.dock` (shown through an IntersectionObserver while the receipt's Checkout is out of view, `inert` while hidden, saying "Updating totals…" instead of a stale total); the empty state (`EmptyState count="0"`), shown at once for an empty cart without waiting for `CartSync`; `CartLoading` only on the server render, while the page's own session check is pending (one request, so no empty-state flash for a signed-in shopper) and while a confirmed signed-in cart loads (on mount it asks `fetchSessionState()` itself and, on `in`, calls `cartStore.signIn()`, which `CartSync` shares; a failed sign-in falls back to the empty state). On mount it calls `cartStore.price()`. After a Remove, focus goes to the next line's Remove, else the previous line's, else the empty state's link
  - `cart-page-loader.tsx`: `CartPageLoader` (client): `React.lazy` of `CartPage` in a leaf Suspense whose fallback is the static `CartLoading` (`div.cart-loading[aria-busy]`, "Loading your cart…")
  - `cart-page-parts.tsx`: the /cart page's pieces (lazy with it): `PendingLine` (`li.line.line--pending`: the catalogue name or the slug, `RxBadge` unless the catalogue says no Rx, "Qty N", "Price updating…" and a working Remove that speaks through `announce()`; `compact` drops the Remove text for the drawer), `Group` (`section[aria-labelledby]` with the `.group-head`, its h2 counting "N medicines"), `CheckoutLink` (`/checkout` signed in; otherwise `/login?next=%2Fcheckout`, whose plain click calls `openLogin("/checkout")` (with `returnFocusId` when given: the drawer passes the cart pill's id, `CART_PILL_ID`); with `checkSession`, while the store does not know who is signed in, a plain click asks `fetchSessionState()` first and goes straight to `/checkout` on `in`) and `ReceiptNotes` (cash on delivery only while `onlinePayments` is false, the prototype's online-payment and refund lines once it is true)
  - `use-cart-surface.ts`: hooks for the cart surfaces, `CartPage` and the cart drawer (lazy): `useCartSession(count)` (prices on mount; while the mode is unknown asks `fetchSessionState()` once and signs the store in on `in`; `loading` only on the server render and, with no lines ever seen, while that check or a confirmed sign-in is pending) and `useRemoveFocus(order, container, empty)` (an `onClickCapture` handler: after a Remove, the next line's Remove, else the previous line's, else `empty`)
  - `cart-sentences.ts`: `CART_SENTENCES`, the limit, "N in cart" and "removed from cart" sentences spoken by `CartControl`, `CartLineItem` (through `CART_COPY`) and `CartSync`, and the pill's "Opening cart…": one source for all three (first-load with `CartControl`)
  - all fed by the store in `src/lib/cart/`
- `catalogue/`: `Pocket` (the foil pocket, the product card of the rails, category and product pages: `li.pocket#p-<slug>` with the pack under a dome, the name and `RxBadge`, the actives clamped to two lines (three on phones) with the full composition in the title and for AT, the pack line, `StampPrice` and `CartControl`; the name is `a.pocket-link` to `ROUTES.product(slug)`, the Rx badge outside the link; `heading` sets its level, and `priority` makes its image eager with `fetchPriority="high"`, never a preload [C24]; images are lazy otherwise; no hooks, so it renders on the server or in a client tree; CSS in `src/styles/pocket.css`)
- `feedback/`: the customer toast (`toast()`, `dismissToast()`, `<Toaster/>`) and the page's single polite live region (`announce()`, `<LiveRegion/>`), both mounted at the end of `<body>` in `src/app/layout.tsx`
- `film/`: the scroll film:
  - `progress.ts`: the pure maths.
  - `engine.ts`: `createFilm`, one passive scroll listener and one rAF tick, an IntersectionObserver that marks the acts near the viewport `.live`, `measuring` set on `#home` only while it measures, and the `?p=<act>:<progress>` capture jump after load. With `film: false` it does nothing at all.
  - `film-root.tsx`: `FilmRoot` (server), `main#home.home.film-root`. An inline script adds `film` before first paint when motion is allowed, then the sections, then the engine. The server HTML is the full static page, so no JS or reduced motion shows everything.
  - `film-engine.tsx`: `FilmEngine` (client, renders null) starts the engine (which adds `is-running` to `#home`; the pinned layout and hidden start states key on `.film.is-running`, so a page whose engine never runs keeps the static layout) in a layout effect and adds `film` for a soft navigation.
  - CSS in `src/styles/film.css`.
- `form/`:
  - `Checkbox` (the same for its error, including `errorAlert`)
  - `ErrorSummary` (`error-summary.tsx`: the submit summary DESIGN.md asks for, a `.errsum` box titled "There’s a problem"/"There are N problems" listing each error as a link that scrolls its field to the centre (smoothly unless reduced motion) and focuses it, leaving modified and non-primary clicks to the browser; it takes focus whenever `focusKey` changes and is not a live region or alert, so the fields it covers pass `errorAlert={false}`; CSS at the end of `src/styles/forms.css`)
  - `OtpField` (one real input drawn as six boxes, with native paste and `beforeinput` listeners so a pasted or autofilled full code replaces a partial value; pass `ariaLabel` when there is no `<label for>`)
  - `Segmented` (native radiogroup with roving tabindex, arrows, Home and End; LTR only; no error wiring)
  - `TextField` (hint and error ids through `aria-describedby`, `aria-invalid`; the error has `role="alert"` unless `errorAlert={false}`)
  - `otpDigits`
- `home/`: the home page's sections (the bullets below) and the banner carousel reducer and controller hook
  - `CategoryBento` (the static "Shop by category" act, `section#areas[data-act="pass"]`; tiles come from `bentoTiles(homeModel(...))`, whose `BENTO_LAYOUT` picks each category's grid cell and art slugs, so a new live category gets a plain `tile-diab` cell; the `data-in` ranges on the tiles are what the film engine reads; CSS in `src/styles/bento.css`)
  - `Close` (the static closing act, `section#close[data-act="pin"][data-lead]`; `img.close-swoosh` is the mint `/brand/aarvion-mark.svg` alone, 184px, and carries the film's `data-in` pan-in range itself; CSS in `src/styles/faq-close.css`)
  - `Faq` (`section#questions`, six native `<details>`; `#faq-returns` and `#faq-win2age` are link targets and `FaqHashOpen`, a tiny client effect, opens the item a hash points at; the Rx-universal first answer needs `allRx` [C25] and the online-payment copy needs `SITE_CONFIG.onlinePayments`)
  - `HeroBanner` (server; picks the slides with `bannerSlides()` and renders each one's `getImageProps` picture, the first one shown eager with `fetchPriority="high"`; slides 2 to 4 carry `data-src` / `data-srcset` and get their real sources from the hook after window load, because even lazy images are fetched before `load` when near the viewport; each also has a sibling `<noscript>` picture so a no-JS phone can swipe to a real image) inside `BannerCarousel` (client; controls first, then the track of server-rendered slides; the hook alone sets each slide's `is-current`, `is-leaving`, `inert` and image `loading` and reveals the later slides' sources (`revealSlideImages`); styles in `src/styles/banner.css`)
  - `OrderingSteps` (the static "How ordering works" act; its hooks `data-act`, `data-in`, `data-out`, `.step` and `.is-active` are what `film/` reads, so do not rename them; CSS in `src/styles/steps.css`)
  - `Rails` (server; `div.meds#medicines` holding a `section.rail#<categoryAnchor>` per `railPlan()` rail, with an empty `span.anchor` for each category folded into the shared rail, `data-act="pass"` / `data-in` for the film, a `[data-rail-controls]` slot holding `RailControls` (client: the arrows, which page the row by 80% of its width and are `aria-disabled` at each end, and "View all N", a link to `ROUTES.category(slug)` that is always visible on a rail of one category; the shared rail passes no `slug` and shows none; the arrows appear only while the row overflows and scrolling is instant under reduced motion), every pocket image lazy, and the Rx note only when `model.allRx`; CSS in `src/styles/rails.css`)
- `legal/`:
  - `Fact` (a `SITE_CONFIG` value, or `Pending` while unset)
  - `legalMetadata`, for every policy page
  - `LegalPage` (the Operate shell plus the `.prose` column, opening with "Last updated" from `POLICY_VERSION` via the pure `formatPolicyDate`)
  - `LegalSection`
  - `Pending` (the "To be added" chip)
- `overlay/`: the dialog and side sheet and the phone drag-to-dismiss (details below)
  - `src/components/overlay/`: `Overlay` (`variant` `"dialog"` or `"side"`, `title`, `count`, `closeLabel`, `initialFocus`, `returnFocusTo`, `footer`): Radix Dialog supplies the focus trap, Escape, scroll lock and aria-hidden siblings; `Overlay` adds `aria-modal`, returns focus to whatever opened it, or to `returnFocusTo` (Radix only does that for its own Trigger; Safari and Firefox on macOS leave `body` focused after a mouse click, so pass `returnFocusTo` for click-opened overlays) and puts the drag handlers on the sheet head only (never the panel, where a drag would fight the scrolling body). Below 640px it is a bottom sheet (CSS).
  - Also the pure phone bottom-sheet drag thresholds in `drag.ts` (28% of height, or 24px at 0.45px/ms)
  - `useDragDismiss`, which returns pointer handlers for the sheet head. The panel follows the finger through an inline transform and carries `is-dragging` from the first pointerdown until it closes (that class holds the CSS open animation off; removing it while open would replay the entrance). Only the inline transition is cleared after a snap-back
- `product/`:
  - `ProductView` (the product page body: the `Gallery` beside the buy box in the fixed order brand, composition, pack, price, then `VariantSwitcher`, `CartControl`, the order limit and the Rx note (only when `rxRequired`), then the facts and up to four related `Pocket`s; the page is `src/app/(store)/product/[slug]/page.tsx`, prerendered by `generateStaticParams`, with `export const ensureStatic = "navigation"` so an unprerendered slug waits for its static result and `notFound()` is a real 404 on the first hit and `generateMetadata` (title = the product name, description = composition and pack) awaits `params` safely for the same reason; `dynamicParams` cannot be used with Cache Components)
  - `Gallery` (JS-free scroll-snap track with 64px thumbnail anchors; the first photo is the LCP, eager with `fetchPriority="high"`, never preloaded [C24]; Win2Age caption when `imageSource` is `win2age`)
  - `ProductFacts` (server-safe `dl.product-facts`: the Legal Metrology declarations in fixed order, ending with customer care from `SITE_CONFIG.customerCare`; an unknown fact is `Pending`)
  - `VariantSwitcher` (`nav[aria-label="Strengths"]` of real links to `ROUTES.product(slug)` in `compareVariants` order, `aria-current="page"` on the current strength, nothing for a family of one; no script and no live region; CSS in `src/styles/product-facts.css`)
- `rx/`: the prescription upload client and form (lazy surfaces only; `rx-api.test.ts` fails if any module outside `rx/` value-imports them):
  - `rx-api.ts`: `uploadRx({ blob, patientName, stagingId? }, { signal })` (staging, then the bytes by the slot's `mode`: `direct` PUTs them, `client-token` dynamic-imports `@vercel/blob/client` and calls `upload(pathname, blob, { access: "private", handleUploadUrl: "/api/prescriptions/blob-token", clientPayload: stagingId, contentType })`, where Blob's "already exists" counts as uploaded; then finalise, where 201 and 200 (an already finalised slot, #244) are both success with the server's record) and `listRx()`; nothing throws or logs; a PUT lost in transit is resent once, a PUT 409 starts one fresh slot, a 503 `busy` finalise waits `Retry-After` up to `RX_BUSY_RETRIES` (3) times; once the bytes are sent, only a success, a 410 or a 422 file refusal settles the slot; every other finalise answer (`upload_unconfirmed`, `network`, `busy` after the retries, `unauthenticated`, `invalid_request`) is never retried and returns its `stagingId`, and a later call with it finalises that slot exactly; a 410 on such a resume is `upload_unknown`, never a success
  - `prepare-file.ts`: `prepareRxFile(file)` (type by MIME or extension; a photo over 1.5 MiB or 2560 px, or any HEIC, is redrawn as a JPEG at most 2560 px at quality 0.85, never with its short side under the server's 400 px minimum; a photo longer than 7.5 : 1, which the server always refuses, is refused at once as too small; a PDF goes as is; over 8 MiB is refused with the prototype's wording); a convenience, the server decides
  - `rx-file-picker.tsx`: `RxFilePicker` (controlled by the form): the drop zone (`is-over`, `is-invalid`, the fine and coarse titles), the hidden, labelled file and camera inputs, and the file card (an image thumbnail from an object URL, revoked with the card; no PDF preview; Remove refocuses "Choose a file"); "added" and "removed" go through `announce()`
  - `rx-messages.ts`: `patientError()` (the server's name rule) and `rxFailure()`, which says where a failed upload's message goes (drop zone, name field or form note) and its words
  - `rx-upload-form.tsx`: `RxUploadForm({ onUploaded, onCancel })`, `form.form#rx-form` with the picker, the patient field and the declaration; one problem keeps its field alert, two or more show one focused `ErrorSummary`; one send at a time (`aria-busy`, busy button); the `stagingId` rx-api hands back for any answer that does not settle the slot is kept until a success, a settled answer or a new file, so the next Send resumes it, and an answer with a wait (`upload_unconfirmed` 30 s, `busy` 5 s) holds Send (`aria-disabled`) with a visible countdown (`#rx-wait`); a 401 announces the sign-in note (the dialog takes focus), calls `openLogin(undefined, { returnFocusId: "rx-send" })` so the dialog returns focus to Send, and keeps the file; on `SIGNED_IN_EVENT` the note says "Press Send"; server file errors go on the drop zone (announced, picker focused), others in a focused `.note--bad` (not also announced); success focuses a note naming the patient as the server recorded it
  - `load-rx-upload-form.ts`: `loadRxUploadForm()`, the dynamic import pages use to mount the form
  - `rx-copy.ts`: `RX_COPY` (prototype wording; entries marked NEW await owner approval; `reasons` words each R1 rejection reason) and `fileSize()`
  - `rx-page-copy.ts`: `RX_PAGE_COPY` (the /account/prescriptions and list strings; NEW entries await owner approval), `formatIstDay(ymd)` ("12 May 2027") and `istDayOf(iso)`; import-free, so the server page reads its title without importing an upload module
  - `rx-page-loader.tsx`: `RxPageLoader` (client): `RxPage` as its own chunk behind a leaf Suspense whose static fallback is `RxLoading` (`aria-busy`)
  - `rx-page.tsx`: `RxPage` (client, lazy): asks `fetchSessionState()` first and calls `listRx()` only when signed in; signed out (or a list 401) shows `EmptyState` "Sign in to upload a prescription" whose link is `/login?next=%2Faccount%2Fprescriptions` and whose plain click calls `openLogin(ROUTES.uploadRx)`; `SIGNED_IN_EVENT` re-reads, and after a sign-in that replaces the panel focus goes to the list's h2 (`#rx-heading`); an unknown session or failed first read shows a note and Try again, and a re-read that fails while the list shows keeps it with that note; signed in, `.tab-head` and `RxList`; empty is `RxEmptyList`, `EmptyState`'s markup with the shared `.empty--compact` drawn locally, so the first-load `EmptyState` has no compact prop (a drift test keeps the class structure equal). The upload form is not mounted yet
  - `rx-list.tsx`: `RxList({ items, onUploadAnother })`, `ul.rx-list` of `li.rx-item`: the recorded patient name, "Photo" or "PDF · N pages" with the IST upload day, the `StatusTag` (under review, approved until the server's `validUntilDay`, expired on `expiredOnDay`, rejected), the why line (the reason and the pharmacist's note, with Upload another when `onUploadAnother` is given), and View, a new-tab link to `rxFileUrl(id)` (the R5 file route; the bytes never pass through page script)
- `checkout/`: the checkout page's client code (the reduced header is O14 part 1; the rail, the steps and the API client follow):
  - `checkout-copy.ts`: `CHECKOUT_COPY`, the shell's strings (prototype wording; entries marked NEW await owner approval)
  - `reduced-header.tsx`: `ReducedHeader` (server): `header.store-head.store-head--reduced` with the logo home link and `p.sh-secure` "Secure checkout"
- `search/`: the header search, mounted by `withStoreChrome` in the `StoreHeader` `search` slot on every customer page (404s included):
  - `HeaderSearch` (client; the `form.search` with `input#q`, the strength chips and the panel; `STRENGTH_CHIP_FAMILY` and `strengthChips` in `strength-chips.ts` give the chips from the family's variants, none if it is gone; Escape on a chip closes the panel and refocuses `#q`; focus opens it, pointer and mouse down on the chips are prevented so a press does not blur the input, `focusout` outside the form closes it, submit and Enter choose the first or active result; on `/` a result whose `#p-<slug>` pocket exists is scrolled into view, marked `is-found` and its Add or + is focused, anywhere else it goes to `/product/<slug>`; the count is announced through `announce()`, a 429 shows "Too many searches" and is never retried; Escape closes the list, then clears the field, and stops bubbling to ancestor handlers while it does either (a Radix dialog listens in the capture phase and is not protected; one mounting this search would need its own guard); a `[data-search]` click anywhere focuses `#q`; without JS it is a GET form to `/#medicines`), and its parts:
  - `highlight` (pure, no RegExp)
  - the `SuggestionList` listbox (shelf order kept; styles in `src/styles/search.css`): a lazy chunk with its prices (`PriceInline`, `Rupees`, the pricing helpers) and `highlight`, loaded by `HeaderSearch` on the first focus, pointerdown or input in the search form (retried on the next one if it fails). `HeaderSearch` keeps the `input#q` and its value and never remounts it (#175); until the chunk arrives the combobox has no options, so `aria-expanded` is false and there is no `aria-controls` or `aria-activedescendant`, and the list then filters on the current value (`header-search-lazy.test.tsx`, `header-search-ime.test.tsx`)
  - `useCombobox` (WAI-ARIA 1.2 combobox keys and ids; no live region of its own)
  - the search hook `useProductSearch` (`SEARCH_DEBOUNCE_MS` = 150; no request for an empty query without a strength; 429 is `limited`, not retried until the query changes; nothing logs query text)
- `shell/`:
  - `AnnounceBar` (client; rotates one notice per 5 s at 720px and below unless reduced motion)
  - `Brand` (`placement` `footer` or `header`)
  - `CategoryBar` (server; live categories then All medicines; skips anything not live; each link is a `CategoryBarLink`, a client link that sets `aria-current="page"` on the current path, in the 880px chip row too; the `usePathname()` leaf is in `Suspense` with the plain link as fallback)
  - `EmptyState` (dashed well with a dot-matrix count, title, copy and actions)
  - `OperateShell`
  - `SkipLink`
  - `StoreFooter`
  - `StoreHeader` (client; `search` (`HeaderSearch`), `account` (`AccountPill`) and `cart` slots with static defaults; `is-stuck` shadow from an IntersectionObserver on `[data-announce]`, never a scroll listener)
  - `withStoreChrome` (the shared store chrome)
- `src/components/ui/dialog.tsx`: the shadcn dialog primitives, restyled for Aarvion (generated, edited)
- `src/components/ui/input-otp.tsx`: the shadcn `InputOTP` wrapper, trimmed to the one part `OtpField` uses (generated, edited; no `lucide-react`)

### src/config/

- `routes.ts` (`ROUTES`, the one map of store links, including `checkout` (`/checkout`, built in phase O; the cart's Checkout links there), and `PENDING_ROUTES`, the linked pages that must still 404 until built; each page's task deletes its entry)
- `site.ts` (`SITE_CONFIG`: legal name, address, and the pending legal facts, all `null` until the owner supplies them; `legalValue()`, `pendingLegalFields()`, and `assertLegalConfigComplete()`, the H4 production gate; `resolveSiteMetadataBase()`)

### src/fonts/

- `src/fonts/`: committed `.woff2` subsets and `index.ts` (`next/font/local`), built by `pnpm fonts:subset` from `assets/fonts/`

### src/lib/

- `cart/`: the client cart (the guest cart in `sessionStorage`; signed in, the server cart through `api.ts`):
  - `api.ts` the browser client for `/api/cart/**` (`getCart`, `addItem`, `setQty`, `removeItem`, `mergeCart`, `quoteCart`; nothing throws, 15 s timeout, anything unexpected is `network`, a refusal carries the unchanged cart as `view`)
  - `cart.ts` the record-shaped UI cart; `CART_LIMITS` and `CartBlock` are re-exported from `src/server/cart/rules.ts`, and `applyCart` (actions `inc`, `dec`, `set`, `remove`) delegates to its `addLine` and `setLineQty`; the storage keys `CART_GUEST_STORAGE_KEY` (`aarv-cart-guest-v1`) and the old `CART_UI_STORAGE_KEY` (`aarv-cart-ui-v0`)
  - `store.ts` `cartStore`: the guest cart in `sessionStorage` key `aarv-cart-guest-v1` (`{ lines: [{ slug, qty }] }`, re-capped with the shared rules on read; reading never writes) with a cached `getSnapshot`, a frozen `{}` server snapshot, `price()` (quotes a stored guest cart at once when no current view exists and no quote is waiting or in flight, so a quote that gave up after its retries is tried again; the cart page calls it on mount instead of waiting for `CartSync`'s idle mount; a no-op signed in; `guest-quote.ts`'s quoter reports `busy()`), `getView()` (a quote of the guest lines, fetched by `guest-quote.ts`, a lazy chunk loaded when the guest cart is not empty: each change re-quotes through `quoteCart` after 400 ms of quiet, a failed quote keeps the last good view, marks it stale (`isViewStale()`) and retries after 1, 3 and 8 s, and lines the server says are no longer sold are dropped with one `removed` issue) and `onIssue()` (`CartIssue`: `removed`, `refused`, `sync_failed`, `trimmed`, spoken by `CartSync`) (drops the old `aarv-cart-ui-v0`, never migrated). Signed in (the signed-in half is `user-mode.ts`, a lazy chunk loaded when a session exists or a sign-in is announced, so a guest first load does not ship it): `signIn()` merges the guest lines (the shopper's current snapshot) into the server cart once, clears guest storage only after the server confirms, and switches `getMode()` to `user`; concurrent calls share one promise, a change made while it runs is re-applied afterwards, and it emits `removed` and `trimmed`. In user mode a change applies the shared rules at once, then goes to the server one request at a time in order (a + as a relative `addItem`, so it lands on the server's quantity and not this tab's cached one; the rest as an absolute `setQty` or a delete); the server's lines win when it replies (and a reply that drops a retired product emits `removed`), a refusal or a lost request reverts to them and emits an issue, and a tap made while signing in that the merged cart refuses emits `refused`, `refresh()` reloads the server cart through the queue (quiet: a failed reload says nothing and reverts no pending tap, apart from a 401; one waiting refresh is enough; also run after a request that timed out, which the server may still have applied), and a 401 drops to an empty guest cart (`toGuest()`, which bumps an epoch so queued replies from before it are ignored; `toGuest(true)`, for a signed-out page load, leaves a signed-in store alone) (drops the old `aarv-cart-ui-v0`, never migrated)
  - `use-cart-lines.ts` the client hook
  - `use-cart-view.ts` `useCartView()`: the current quantities joined with the facts of `getView()` (a slug not priced yet is `pending` and left out of `totals`, which come from `cartTotals`; `updating` when the view is stale or a slug is pending; the server snapshot is empty); it does not start a quote itself: `CartSync` does on load, and the cart page calls `cartStore.price()` on mount. Imported only by the lazy cart page and drawer, never by first-load code
  - It holds slugs and quantities only, never prices (a guest's come from `quoteCart`, a signed-in shopper's from the server cart, both from Mongo), capped at 10 per product and 20 per order. Signed in, the server cart is the truth and the store applies the same rules optimistically.
- `catalogue/banners.ts` (the home banner slides and the banner fallback: `bannerSlides()` keeps a slide only while its packs are live and never lets a Win2Age pack lead)
- `catalogue/display.ts` (client-safe wording of catalogue data, ported from the prototype's `build.mjs`: `fullComposition`, `actives` (preservatives and salt forms dropped, each strength one non-breaking unit), `packDisplay`, `strengthTokens`, `shortName`, `plural`, `countWord`, `pocketImage` (the cutout, else the first photo), `categoryAnchor` and the `PocketProduct` type; type-only imports from `src/server`)
- `catalogue/home-model.ts` (client-safe model of the home bento and rails: `homeModel`, `bentoTiles`, `tileList`, `BENTO_LAYOUT`, and `railPlan` / `RAIL_RISES` for the rails: a rail per category with two or more products, then one shared rail, titled "Diabetes and respiratory care" or "More medicines", for the single-product categories; imports only `catalogue/order` at runtime)
- `catalogue/origin.ts` (`countryOfOrigin(manufacturer)`: "India" iff the address names an Indian place from `INDIAN_ADDRESS_MARKERS` (whole word, any case, not a street name), else null, so the page shows "To be added"; extend the marker list, never guess)
- `catalogue/revalidate.ts` (`revalidateCatalogue()`: expires every cached catalogue read now, `expire: 0`; every catalogue write calls it)
- `catalogue/tags.ts` (`CATALOGUE_TAG` and the `productTag`, `familyTag` and `categoryTag` builders the cached reads are tagged with)
- `catalogue/json-ld.ts` (`productJsonLd(p, base)`: schema.org Product with the selling price, the manufacturer's name only when the catalogue has one, and never `availability`, `aggregateRating` or `review`; `jsonLdScript` escapes `<`; `productMetadata(p)`: the title (name and actives), the MRP and price description, the canonical path and the share image; the product page renders one `application/ld+json` block)
- `cn.ts` (`clsx` + `tailwind-merge` class helper)
- `format/rupees.ts` (Indian rupee formatting)
- `india-states.ts` (`INDIAN_STATES`: the 28 states and 8 union territories as a `const` tuple, spelled as the prototype's checkout `<select>`; import-free and client-safe; `server/account/india.ts` re-exports it)
- `motion.ts` (`REDUCED_MOTION_QUERY`, `MOTION_ALLOWED_QUERY`, `prefersReducedMotion()` and `motionAllowed()`: the one place client code asks the reduced-motion question; the film's inline flag script keeps its own literal)
- `site-url.ts` (`siteUrl()`: `APP_URL` through `getSiteEnv()` and `resolveSiteMetadataBase`, else `http://localhost:3000`, but a production deploy without a valid `APP_URL` throws; server-only; used by the sitemap, robots and JSON-LD)
- Also `next-url.ts` (`sanitizeNext(raw)`: the `?next=` guard for post-login redirects; returns "/" unless the value is a same-origin path of at most 512 characters with no backslash or control character and not under `/login`, `/api/` or `/dev/`; it checks the resolved output, because dot segments collapse (`/.//x` becomes `//x`), and blocks the prefixes case-insensitively (a malformed percent escape returns "/"); use it for every `next` read from a URL and pass the result straight to `router.replace`/`push`/`redirect`, never decode it)

### src/server/

- `src/server/`: business logic (below)

### src/styles/

ported prototype CSS imported by `globals.css`.

- `auth.css`: the /login page and the login card, `.auth-*`, `.otp-meta`, `.otp-timer` (flows.css v2 360-399 and its responsive auth rules); the Change link's hit area is padded to 44px
- `banner.css`: the home banner carousel, `.hero*`, `.slide*`, `.dot-fill` and `@keyframes dot-run`
- `banner.test.ts` (the autoplay fill equals `AUTOPLAY_MS` and pauses under a hold or the pause)
- `base.css`: one merged `@layer base` with resets, focus, type and utilities
- `bento.css`: the home's category bento, `.areas`, `.sec-head`, `.bento`, `.tile*`, `.ta*`
- `buttons.css`: `.btn*`, `.link`, `.spin`
- `cart-control.css`: `.cart-ctl`, `.btn-add`, `.stepper`
- `cart.css`: the cart page's own states (`.cart-loading`, the drawer's `.cart-drawer-foot`, `.line--pending`, `.line-pending`), the cart line (`.line*`, `.well`, `.mrp`, `.line-stepper`, `.line-remove`, `.line-max`), the compact lines, the receipt (`.receipt`, `.sum*`, `.sum-updating`), the cart page grid and the phone `.dock`, with their responsive rules (flows.css 474 to 545 and 553 to 563 plus the cart rules of its 960, 720 and reduced-motion blocks; `.qty` is `.line-stepper` because `cart-control.css` owns `.qty`; `.empty*` is `empty.css`)
- `catbar.css`: the category bar and the 880px chip row, `.catbar*`
- `category.css`: the category page's foil sheet, coming-soon panel and other-category pills, `.cat-*`
- `checkout.css`: the reduced header (`.store-head--reduced`, `.sh-secure`), the progress rail `.prog*`, `.co-*`, `.cstep*`, the option cards `.opts`, `.opt*`, `.opt-add`, `.addr-form`, `.review*` and `.place*` (flows.css 566 to 619, 287 to 320 and 786 to 800)
- `checkout.test.ts`: imports, the ported rules and the `--color-line-strong` fix
- `css-hygiene.test.ts`
- `empty.css`: the empty-state well, `.empty*` and `.well-count`, and the drawer's `.empty--compact` (also the empty prescriptions list's)
- `faq-close.css`: the home's questions and closing act, `.faq*`, `.act-close`, `.close-*` (static; `.act-close .field` is scoped because `forms.css` owns `.field`)
- `film.css`: the scroll film, every rule under `.film.is-running` (the ordering act pinned 200lvh and the close 110lvh, 160lvh and 80lvh on phones; motion is transform and opacity only, from `--ti` / `--to`; `.film-root.measuring` is a descendant selector, never `html.measuring`)
- `footer.css`: the store footer, `.foot*`
- `forms.css`: `.field`, `.field-box`, `.input`, `.check*`, `.seg*`
- `header.css`: the announcement line and store header, `.announce*`, `.store-head`, `.sh-*` (with the cart pill's pressed `[aria-busy]` state while the drawer loads), `--row-h` and `--hdr-h`
- `notes.css`: `.note*`, the inline note box (flows.css 193 to 205)
- `otp.css`: `.otp*`
- `overlay.css`: `.sheet-*` dialog, side drawer and phone bottom sheet, as `@keyframes` on Radix `[data-state]`, and `.sheet-actions` (the drawer foot's two buttons)
- `overlay.test.ts` (compiles `globals.css` and checks the scrim rule)
- `pocket.css`: the product card, `.pocket*`, `.blister` (the dome over `dome-floor.webp`, `--bh` 188px) and `.str`
- `product.css`: the product page layout, `.product`, `.gallery*`, `.buy*`, `.rx-note`, `.related*`
- `product-facts.css`: the product facts block and strength chips, `.product-facts*`, `.strengths`, `.strength-chip`
- `prose.css`: the policy reading column, `.prose*` (62ch, title-size h2, hairlines between sections) and the `.pending` "To be added" chip
- `prose.test.ts`
- `quick-trust.css`: the home quick-action cards and trust strip, `.quick`, `.qa*`, `.trust*`, and the `.home` 1280 width token
- `rails.css`: the home product rails, `.meds`, `.rail*` (strip, row, aside, the `[data-rail-controls]` slot, the arrow and "View all" rules, the `.is-open` / `.is-grid` sheet) and the phone scroll-snap row (`--pw` at least 164px)
- `rx.css`: the prescription upload and list, `.drop*`, `.file*`, `.rxc`, `.rx-doc`, `.tab-head*`, `.rx-list`, `.rx-item`, `.rx-title`, `.rx-meta`, `.rx-why` (flows.css 621 to 651 without `.opt*`, 727 to 729, 743 to 752 and `.file-info` from 784), and the page's `.rx-page`, `.rx-new` and phone rules (725, 610 to 611, 856, 865 to 868)
- `section-token.test.ts` (compiled CSS has no `.h-section` height)
- `shell.css`: the Operate shell, `.band*` and `.work*`
- `shell.test.ts`
- `stamp.css`: `.dm`, `.stamp*`, `.off`, `.price-inline`, `.rx`, `.tag*`
- `steps.css`: the home's ordering act, `.act-steps`, `.step*`, `.perf*`, `.doc*`, `.log*`, `.label*` (static rules only; `.film` rules come with the film wiring)
- `toast.css`: `.toast*`, and the 96px offset above the /cart phone dock while it shows (`body:has(.dock.is-shown)`, the prototype's `dock-on`)
- `tokens.test.ts`
- all but `base.css` are imported `layer(components)`

### components.json

- `components.json`: shadcn/ui config; only `dialog` and `input-otp` may be added (UI plan ruling). After `shadcn add`, swap `lucide-react` for `Icon`, import Radix as `@radix-ui/react-dialog`, remove any `lucide-react`, `tw-animate-css` or `cn` package the CLI adds, revert its `globals.css` edits, and put `// @generated shadcn` on line 1

### tests/

- `tests/int/`, `tests/helpers/`: integration tests and their helpers

### e2e/

- `e2e/`: Playwright specs

### scripts/

- `check-rx-trace.ts` and its entry `check-rx-trace-run.ts` (`pnpm check:rx-trace`, run by CI after `pnpm build`: fails unless all five rx routes' traces ship pdf-lib, sharp, their hashed `.next/node_modules/<pkg>-<hash>` links and the PDF worker asset)
- `db-indexes.ts`
- `merge-gate.sh`
- `pr-size.ts`
- `seed.ts`
- `shoot.mjs` (screenshots; `--viewport-only`, `--motion`, `--click <selector>` and `--wait <ms>`)
- `subset-fonts.ts`
- `vercel-build-gate.ts` and its entry `vercel-build-gate-run.ts` (run by `pnpm vercel-build` before `next build` on Vercel: fails unless `FILE_STORE=blob` and `BLOB_READ_WRITE_TOKEN` are set; the entry runs unconditionally, never behind `import.meta.main`, which Node before 24.2 leaves undefined)
- `sync-product-images.ts`
- Python asset tools
  - `build_stage0_docs.py`
  - `composite_store_banners.py`
  - `make_cutouts.py`
  - `render_foil.py`
  - …

### data/

- `product-images.json` (generated)
- `products.json` (seed source)
- `source/` (Drive analysis)

### public/

- `public/brand/`: the official logo variants and app icons served to the site, copied from the masters (usage guide in its README)
- `public/foil/`, `public/banners/`: foil, dome and banner rasters copied unchanged from `design/prototype/assets/`, each with a `.json` provenance sidecar (`scripts/public-provenance.test.ts`)
- `public/products/`: generated, content-hashed product images

### assets/

- `assets/`: source photos and cutouts; `brand/official/` (the traced logo masters, made by `scripts/trace_logo.py`); banner scenes; `fonts/` (source TTFs, OFL licences, `SOURCES.json`, README)

### design/prototype/

- `design/prototype/`: the approved hi-fi prototype (excluded from ESLint)

## Server modules

| Module | Responsibility |
| --- | --- |
| `env.ts` | `getEnv()`, `getSiteEnv()` (only `APP_URL` and `VERCEL_ENV`, validated on their own; in production a missing or invalid `APP_URL` throws, never a localhost fallback), `requireEnv(key)`, `EnvError`, `resetEnvForTests()` |
| `deps.ts` | `getDeps()` → `{ sms, email, payments, files, now }`; `setDepsForTests`, `resetDepsForTests`; re-exports `readOutbox` |
| `providers/` | `types.ts` (interfaces, `PaymentGateway`, `GatewayError`), `mock-sms.ts`, `mock-email.ts`, `outbox.ts` (`dev_outbox`), `fake-payments.ts` (the Mongo-backed fake gateway in `dev_fake_gateway`; `simulateFakePayment`, `signFakePayment`, `signFakeWebhook`; refused where `isMockForbidden()` holds), `memory-files.ts`, `local-files.ts` (`FILE_STORE=local`, dev disk store), `blob-files.ts` (`FILE_STORE=blob`, private Vercel Blob; maps the SDK's already-exists error to `FileExistsError`), `file-store.ts` (`createFileStore`, the lazily resolved `getDeps().files`), `file-keys.ts` (`assertSafeKey`, `assertStoredType`, `FileExistsError`, `FileTooLargeError`, `DEFAULT_MAX_READ_BYTES`), `guard.ts` (`isMockForbidden`, `PRODUCTION_DB_NAME`) |
| `payments/paid.ts` | `isPaid(payment, orderAmountPaise)`: the one rule that a gateway payment pays an order (`captured`, exactly the order's amount and nothing refunded); O10 uses it, the gateway contract tests it |
| `payments/webhook-events.ts` | the webhook's event dedupe store (O12), `webhook_events`: `claimEvent(id, event, now)` → `{ status: "claimed", token }` (inserted as `processing`, or a takeover of a `failed` row or a claim older than `WEBHOOK_CLAIM_MS` = 5 min, one conditional update so concurrent takeovers have one winner; every claim stores a fresh random `claimToken`), `duplicate` (`done` or `rejected`, a signed but malformed event, never retried) or `in_progress` (a live claim); `finishEvent(id, token, "done" \| "failed" \| "rejected", now)` changes only the `processing` row still holding that token, else returns false and logs the event id (a superseded delivery never overwrites a takeover's outcome); rows hold the event id and name only |
| `payments/webhook.ts` | `handleRazorpayEvent(payload, now)` (O12), run by the webhook route after the signature verified and the event was claimed: a zod `discriminatedUnion` on `event` reads ids only (`payload.payment.entity.id` `^pay_…`, `.order_id` `^order_…` or null; `payload.refund.entity.id` `^rfnd_…`, `.payment_id`), never an amount; `payment.captured` and `order.paid` → `capturePayment(source "webhook")` on the order found by `findOrderByGatewayOrderId` (a payment of no order of ours is ignored; a `GatewayError` is rethrown so Razorpay retries); `payment.failed` → one `payment.failed` audit row per (order, payment) (`dedupeKey`), nothing else; `refund.processed` → `markRefundProcessed`, `refund.failed` → `releaseFailedRefund` (a false is "not recorded yet", left to the cron's poll); any other event is a no-op; a handled event whose ids do not parse throws `MalformedEventError` (fixed message, no body text; the route stores it `rejected`); other errors are rethrown; logs carry ids only |
| `providers/razorpay.ts` | `createRazorpay(env)`: the Razorpay gateway over `fetch` (no SDK): Basic auth, a 10 s timeout per request, path ids checked, refunds found by receipt before any POST; a 401 or 403 is `GatewayError("auth")` (our keys refused, a configuration fault), 404 and an unknown-id 400 are `not_found`, 429 and 5xx `unavailable`, other 4xx `rejected`; payment and webhook signatures compared timing-safe after a lowercase 64-hex check; no logging |
| `providers/none-payments.ts` | `nonePayments`, the gateway for `PAYMENTS_PROVIDER=none`: every async call rejects `GatewayError("payments_disabled")`, both verifiers return false, `publicKeyId` is null; not a mock, so production may use it |
| `dev-only.ts` | `requireDevRoute()`: `notFound()` whenever mocks are forbidden |
| `http.ts` | `HttpError`, `jsonResponse` (`no-store`), `readCappedBytes` (a body as bytes under a cap, 413 `payload_too_large`, also without a Content-Length), `readJson` (16 KB cap, exact `application/json`), `withErrors` |
| `db/client.ts` | one cached `MongoClient` per process on `globalThis` (survives HMR, drops a failed connect); `getDb()` uses `MONGODB_DB` |
| `db/indexes.ts` | `registerIndexes(collection, specs)` (names mandatory), `ensureIndexes(db)` (creates missing indexes by name) |
| `db/transaction.ts` | `withTransaction(fn)`: one transaction on a fresh session (`TRANSACTION_OPTIONS`: snapshot read concern, majority write concern), returning `fn`'s value; the driver retries `fn` on a transient error, and an unknown commit result is rethrown |
| `db/register-all.ts` | imports every module that registers indexes, for `pnpm db:indexes` and int tests |
| `catalogue/` | `schema.ts` (zod), `pricing.ts` (`sellingPricePaise`, `percentOff`; client-safe), `cart-totals.ts` (`cartTotals`: packs, MRP, discount, payable from each line's MRP; client-safe, its own module so the lazy cart surfaces do not add it to first-load code that imports `pricing.ts`), `categories.ts`, `collections.ts`, `seed.ts`, `search.ts`, `queries.ts` (also `getPurchasableBySlugs`: a direct, never cached read of the active products in live categories, for cart pricing), `order.ts` (pure `compareVariants`, `orderForShelf`; client-safe) |
| `cart/rules.ts` | pure cart rules, client-safe and import-free: `CART_LIMITS` (10 per product, 20 per order), `CartLine`, `addLine`, `setLineQty`, `removeLine` (a refused or no-op change returns the same array; `product_limit` then `order_limit`), `capLines` (untrusted input to a valid cart, cut at 20 packs from the end) and `mergeLines` (max per slug, server order first, idempotent); lines are an array, so a slug like `__proto__` is ordinary |
| `cart/carts.ts` | the `carts` collection (`CartDoc`: one document per user, lines as an array plus `rev`, never a price), `readCart` and `mutateCart`: every write is a compare-and-set on `rev`, a no-op returns the same array and writes nothing, a missing cart inserts at `rev: 1` (E11000 retries), and 25 lost races, or a 2 s total deadline (`performance.now()`, with capped exponential jitter between tries), throw `HttpError(409, "cart_conflict")`; `clearCart(userId, rev, now, session?)` empties the cart only at that `rev` (with `$inc: { rev: 1 }`), true when it cleared, and joins a transaction through `session` |
| `cart/service.ts` | the priced cart: `getCart` and `getCartWithRev` (the same, plus the `rev` of the exact cart priced, for checkout; reprices from Mongo; retired lines are deleted in the same write and listed in `removed`; on 409 it falls back to the unpruned view), `addToCart`, `setCartQty`, `removeFromCart` (every change first drops retired lines, so a hidden product never counts toward a cap, and a refused change still writes the pruned cart; `CartResult` errors `product_not_found`, `product_limit`, `order_limit` leave the live cart untouched); `mergeGuestCart` (retired lines dropped on both sides before `mergeLines`, reports `trimmed`, writes nothing on a replay) and `quoteLines` (no write) |
| `cart/http.ts` | what the cart routes share: the zod input schemas (`AddBody`, `SetBody`, `LinesBody`), `limitCartUser`, `slugParam` and `cartResponse` (the 200, 404 and 409 mapping, with the refresh header) |
| `account/india.ts` | re-exports `INDIAN_STATES` from the client-safe `src/lib/india-states.ts` |
| `account/addresses.ts` | the address book on `users.addresses` (personal data under the DPDP Act): `plainText(min, max)` (trimmed, no `\p{Cc}` or `\p{Cf}`), `AddressInput` (strict, every field capped), `AddressDoc`, `AddressSnapshot` (what an order copies), `AddressView`, `ADDRESS_LIMIT = 10`; `listAddresses` (default first, then newest), `getAddress` (reads the caller's own document, so ownership is by construction), `addAddress` (one conditional pipeline update: the 10 cap is in the filter, so parallel adds cannot exceed it; the first or a `makeDefault` address clears the other defaults in the same write; user text goes in through `$literal`) |
| `auth/` | `identifier.ts`, `otp.ts`, `users.ts`, `sessions.ts`, `cookie.ts`, `login.ts` (`sendOtp`, `verifyOtpAndLogin`), `guards.ts` (`getAuth`, `requireUser`, `requireRole`, `sessionRefreshHeaders`: the `Set-Cookie` that re-issues the sliding customer cookie, which every customer route that calls `requireUser` merges into its response), `roles.ts` |
| `security/` | `rate-limit.ts` (`hitRateLimit`, `peekRateLimit`, `resetRateLimit`), `client-ip.ts` (`clientIp`, `ipBucket`), `origin.ts` (`assertSameOrigin`) |
| `audit.ts` | `appendAudit(entry, { session }?)` → whether a row was written, the only writer of `audit_logs` (with a session the row commits or aborts with that transaction; a row with `dedupeKey` is written once per key, a repeat is skipped (false), and only outside a transaction) (actions `auth.login`, `auth.logout`, `rx.upload`, `rx.view`, `order.place`, `order.status`, `payment.paid`, `payment.mismatch`, `payment.failed` (the webhook's, one per order and payment), and the refund money-state rows `refund.requested`, `refund.processed`, `refund.failed` (a failure that will be retried), `refund.blocked` (every block, with its reason) and `refund.mismatch`, each written in the store transaction of its change) |
| `orders/status.ts` | pure state machine: `ORDER_EDGES`, `transition()`, `initialStatus()`; the actor table (`forbidden_actor`) and the `OrderEffect`s `refund`, `flag_refund`, `unflag_refund` |
| `orders/rules.ts` | client-safe order rules (a client import allowed by `server-imports.test.ts`): `COD_LIMIT_PAISE`, the TTLs, `CANCEL_REASONS`, `canCustomerCancel`, `paymentOptions`, `rxNeeded`, `rxUsableAt`, `snapshotLines` |
| `orders/orders.ts` | the `orders` collection and its indexes; `OrderDoc` (with `rev`, the version); `insertOrder` (takes a session; refuses a `rev` other than 0), `findOrderForUser` (ownership in the filter), `findOrderByKey`, `findOrderByGatewayOrderId` (`$type: "string"` for the partial index), `listOrdersForUser` (newest first, 50); `setGatewayOrderId` (links a prepaid `pending_payment` order to its gateway order only while none is stored, `$inc: { rev: 1 }`); `setLatePaymentRefund` (O10: a payment captured on a cancelled prepaid order holding none: `refund_pending`, the payment id and an empty `payment.refund`, conditional on `payment.paymentId: null`, with the `payment.paid` row, meta `late: true`, in the same transaction); `getRxSnapshot(rxId)` (null when none is attached, a missing record reads as rejected; takes a session); `applyTransition`: parses its event with `OrderStoreEvent` (zod, strict: a missing, extra or malformed field throws before any read) and builds the event's fields itself (`payment_captured { paymentId, paidAt }` sets `payment.status: "paid"`; `ship` stores `shipment` from the checked AWB and courier; `deliver` takes `codCollectedAt` on a COD order only; `cancel { reason, note }` stores `cancel` with `by` from the actor); one transaction (its own, or a caller's session, which must be in a transaction; its effects are valid only after the caller's commit) that reads the Rx with the session and runs `transition()` there; for confirm, pack and ship the read is a lock (`findOneAndUpdate` with `$inc: { lockRev: 1 }`), so the Rx is in the write set and a concurrent revocation is a write conflict that the driver's retry decides again; a refusal aborts our own transaction (nothing written, the lock undone), then a `findOneAndUpdate` conditional on `{ _id, status, rev }` as read with `$inc: { rev: 1 }`, so of two concurrent transitions one wins and the other is `conflict`, plus the `order.status` audit row (a failed audit aborts it); `flag_refund` and `refund` set `refund_pending` (and an empty `payment.refund`) in the same write, `unflag_refund` sets `paid`; effects of the committed run are returned once, after the commit; an unknown commit result is rethrown |
| `orders/place.ts` | `PlaceOrderInput` (zod, strict: `idempotencyKey` UUID, `cartRev`, `expectedPayablePaise`, `addressId`, `rxId` or null, `method`), `PlaceError`; `preparePlacement({ user, input, now })`: the checks in the ruling's order, writing nothing: cart (`cart_empty`; `cart_changed` for a stale `rev`, a retired line or a broken cap), price (repriced from Mongo, `price_changed`; both 409s carry the fresh cart and its `rev` from `getCartWithRev`, through `cartRefusal`, so a resubmit with that `cartRev` is accepted), the user's own address (`address_not_found`), the Rx when a line needs one (`rx_required`, `rx_not_found`, `rxUsableAt`; an `rxId` with no Rx line is dropped; judged before the placement transaction, so a revocation in between leaves a `placed` order that confirm, which locks and re-judges the Rx, then refuses), method (`online_payments_disabled` while `onlinePaymentsEnabled()` is false, `cod_limit` over `COD_LIMIT_PAISE`, so nothing over the COD cap is placed until online payments are live); returns the draft (line snapshot, totals, address copy, `rxRequired`, `rxId`); `placeOrder({ user, input, now })`: a replay of `(userId, idempotencyKey)` first (the first order, `replay: true`, even after its cart was cleared; another user's same key is an independent order), then `preparePlacement`, then `nextOrderNumber` outside the transaction (gaps allowed), then one transaction: `insertOrder` at `initialStatus(method)`, for COD `clearCart` at `cartRev` (a miss aborts: `cart_changed` with the fresh cart and its `rev`), the `order.place` audit row (`{ method, packs, payablePaise }`); an E11000 on `userId_idempotencyKey_unique` returns the first order as a replay; prepaid then calls `ensureGatewayOrder` after the commit (a gateway failure still returns the order) and keeps the cart; two keys on one prepaid cart give two `pending_payment` orders (allowed by ruling); nothing logs; `ensureGatewayOrder(order, now)` (pass a freshly read order): the gateway order of a prepaid `pending_payment` order (else `not_payable`), reused when stored, else created for `totals.payablePaise` with `receipt` = the order number and linked through `setGatewayOrderId` (a lost link re-reads and hands off the stored id); a `GatewayError` or no `publicKeyId` is `gateway_unavailable` and stores nothing; returns the `GatewayHandoff` `{ gatewayOrderId, amountPaise, keyId, number }` |
| `orders/payments-config.ts` | `onlinePaymentsEnabled()`: false with `PAYMENTS_PROVIDER=none`, else `SITE_CONFIG.onlinePayments`, or `ONLINE_PAYMENTS_PREVIEW=1` where mocks are allowed; placement refuses prepaid while it is false (`online_payments_disabled`) |
| `orders/refunds.ts` | full refunds only. `executeRefund(orderId, now)` → `requested`, `processed`, `not_due`, `busy`, `failed` (retried), `blocked` (never retried) or `refund_unconfirmed`: takes the order's refund lease (`payment.refund.claimUntil`, `REFUND_CLAIM_MS` = 5 min, timed by a fresh `getDeps().now()`, never the caller's request-scoped `now`) with one conditional update, so of concurrent callers one calls the gateway and the rest are `busy` (an expired lease can be taken over); only a cancelled, `refund_pending`, paid, unrequested and unblocked order is due (a held one is not, F16); refunds `totals.payablePaise` with receipt `refundReceipt(number)` = `rf_<number>` and records the answer with the `refund.requested` row (and `refund.processed` when `processed`) only while the lease is still its own; the captured amount (`fetchPayment`) must equal the total. A permanent refusal blocks the refund for staff (phase D; `blockRefund` sets `payment.refund.blocked`, `blocked`): a mismatch (`amount_mismatch`, a `refund.mismatch` row, never refunded), a lookup or refund call answered `rejected` or `not_found` (`already_refunded` when the lookup showed the payment fully refunded, else `rejected`) or `payments_disabled`, each with a `refund.blocked` row carrying the reason and gateway code (or the captured amount); a blocked refund is never due again and the cron skips it. It gives the lease back (`failed`, a `refund.failed` row, so the cron retries) only for a `failed` answer or an `unavailable` lookup before the POST; an `auth` error (the gateway refused our keys) blocks and writes nothing and keeps the lease until it expires (`failed`, logged by error name only), so a wrong key never blocks a refund; an `unavailable` refund call may have landed, so it keeps the lease until it expires (`refund_unconfirmed`) and the next attempt adopts the refund by receipt. Logs carry the order id and error name only. Its writes are store functions in `orders/orders.ts` (`claimRefund`, `recordRefundRequested`, `releaseRefundClaim`, `blockRefund`, `setRefundProcessed`, `clearFailedRefund`). `markRefundProcessed({ paymentId, refundId, now })` (the webhook's `refund.processed`, the cron's poll) marks the order `refunded` with one `refund.processed` row; `releaseFailedRefund` (`refund.failed`) clears the refund id, with a `refund.failed` row, so the next `executeRefund` asks again; both take ids matching the gateway's patterns (`^pay_[A-Za-z0-9_-]{1,60}$`, `^rfnd_[A-Za-z0-9_-]{1,60}$`, zod), match only the order's pending refund (false otherwise, so a replay writes nothing) and find it through `payment_paymentId` |

| `orders/payment.ts` | `capturePayment({ order, paymentId, source: "checkout" \| "webhook" \| "reconcile", now })` → `placed`, `already`, `refunding`, `mismatch` or `not_captured`: the one path that marks a prepaid order paid (the checkout callback, the webhook O12, the cron O13). Re-reads the order (one already holding the payment is `already`), then fetches the payment afresh (`fetchPayment`; the amount and status never come from a request); an unknown payment (`not_found`, `rejected`) or one not `captured` is `not_captured`, any other `GatewayError` is rethrown; a captured payment of another gateway order, another amount or partly refunded (anything `isPaid()` refuses) is `mismatch`: one `payment.mismatch` row per (order, payment) (meta `source`, `reason` `order`/`amount`/`refunded`/`state`, `paymentId`, `amountPaise`, `expectedPaise`; deduped by `dedupeKey` `payment.mismatch:<orderId>:<paymentId>`), nothing else written, left for staff. A `pending_payment` order is placed in one transaction: `applyTransition(payment_captured)` with the caller session (the store sets `paid`), `clearCart(userId, cartRev)` (a cart edited since placement is kept) and the `payment.paid` row (meta `source`, `amountPaise`); a `conflict` re-reads and decides again, so of concurrent callers exactly one is `placed`; a `cancelled` order with no payment yet (cancelled while the payment was in flight, Review Focus 3) records the payment and makes its refund due in one conditional write (`setLatePaymentRefund`, with a `payment.paid` row marked `late: true`), then calls `executeRefund` at once → `refunding` (also when it throws: logged by name, left to the cron) (the order stays cancelled; `busy`, `refund_unconfirmed` and `failed` are left to the cron, `blocked` to staff; a second report is `already`, so it never refunds twice); another state is `mismatch` (reason `state`). `VerifyBody` (zod, strict: `number` `^AAR-\d{4}-\d{5,}$`, `gatewayOrderId` and `paymentId` `^[A-Za-z0-9_-]{1,64}$`, `signature` `^[0-9a-f]{64}$`); `verifyCheckoutPayment({ user, body, now })`: the user's own order (`not_found`), the body's gateway order id must be the order's and the signature valid (`verifyPaymentSignature`, timing-safe inside the gateway), else `bad_signature`; then `capturePayment(source "checkout")`: `not_captured` → `payment_not_captured`, `mismatch` → `payment_mismatch`, `payments_disabled` → `online_payments_disabled`, any other `GatewayError` → `gateway_unavailable`, otherwise the order as it now is. Logs carry the order id only |
| `orders/order-number.ts` | `nextOrderNumber(now)`, `formatOrderNumber`, `orderMonthKey` |
| `orders/view.ts` | pure customer views, read-only, from the order's stored snapshot (no ids, gateway ids or AWB): `orderTimeline` (placed, rx, confirmed, packed, shipped with courier and tracking link, delivered; a cancelled order ends at a `bad` cancelled step and drops later steps; on hold marks the Rx step `bad`/rejected), `toOrderView` (`canCancel` from `canCustomerCancel`; `canPay` = prepaid, `pending_payment` and `onlineEnabled`, which the caller passes from `onlinePaymentsEnabled()`), `toOrderSummary` and `itemsLabel` ("Sacuwin 100 × 2, Hyloage Eye Drops × 1") |
| `orders/checkout.ts` | `getCheckout(user, now, { onlineEnabled })`: the server-priced cart (`getCart` first, it may prune; then `readCart` for `cartRev`, 0 with no cart), the user's addresses, saved Rx (`rxView` plus `usable` from `rxUsableAt`), the Rx of the last 5 distinct past orders (each Rx read with ownership in the filter), COD options from `paymentOptions`, and the gateway's key id (null while online payments are off) |
| `orders/customer.ts` | the customer's own-order actions, ownership in every lookup (another user's order is `not_found`): `CancelBody` (`reason` from `CANCEL_REASONS`, optional note of at most `CANCEL_NOTE_MAX`, strict); `cancelOrderByCustomer({ user, number, body, now })` applies the typed `cancel` as `customer` through `applyTransition` (only the cancel edges: `invalid_transition` is `not_cancellable`), answers a repeat of the customer's own cancel as ok without writing, re-reads and decides again after a `conflict` (3 tries), then runs `executeRefund` after the commit when the effect is `refund` (logged by order id and outcome; `busy`, `refund_unconfirmed`, `failed` are left to the cron, `blocked` is final; a thrown error is logged by order id and name and never undoes the cancel); a failed re-read after the commit returns the committed order; `reorder({ user, number, now })` is `mergeGuestCart` of the order's `{ slug, qty }` (larger quantity per slug, cut at 20 packs with `trimmed`, retired products in `removed`), so a double tap does not double the cart |
| `orders/http.ts` | the edges of the customer order routes: `limitOrders(auth, "place" \| "mutate", now)` (`orders-place:user:<id>` 20 an hour; `orders:user:<id>` 60 an hour for cancel, re-order, pay and verify; 429 `rate_limited` with `Retry-After`), `numberParam(ctx)` (`^AAR-\d{4}-\d{5,}$`, else 404 `not_found`), `orderErrorResponse(err, headers)` (an error caught after the session was read, keeping the refresh headers; `EnvError` is 500 `server_misconfigured` as in `withErrors`; error name only in the log), `orderViewFor(order, now)` (the `OrderView`, Rx read through `getRxForUser(rxId, userId)`), `PAYMENT_RETRY_AFTER_SEC` (the `Retry-After` of a 503 `gateway_unavailable`) |
| `prescriptions/file-check.ts` | `checkRxFile(bytes)`: magic-byte type (`sniffType`), 1 to 8 MiB; an image is re-encoded with sharp (loaded with `createRequire`, never `import`, which would grow every page's Turbopack browser runtime by about 450 B) to WebP q85 (longest side 3000, shortest at least 400, 50 MP input cap, one frame, EXIF rotation applied, all metadata dropped, 5 s timeout; a re-encode larger than 8 MiB is `too_large`, so every stored file fits the file route's read cap); a PDF goes through `scanPdf` (`pdf-scan.ts`) and is stored unchanged; returns `{ ok, file }` or a named `RxFileError`, plus the sha256 of the stored body |
| `prescriptions/pdf-scan.ts` | `scanPdf(bytes)`: validates a PDF by parsing it, never by pattern: runs `pdf-worker.mjs` in a worker thread; the worker posts `{ ready: true }` once pdf-lib is imported, and only then does the 1 s parse timeout start (refused as `corrupt` on a parse timeout, or an error or exit after ready); a worker that cannot start, or is not ready within `PDF_WORKER_START_TIMEOUT_MS` (5 s), is `busy`, so a cold or loaded instance never refuses a valid PDF or uses up the upload slot; one scan per process with up to four waiting and then `busy` (retryable), and only a clean answer from the worker is `ok`. Residual risk and the Phase D viewer requirement are in its header and `docs/decisions/rulings.md`. It needs `%%EOF` in the last 1024 bytes (a prefilter that can only refuse) |
| `prescriptions/pdf-worker.mjs` | the worker (plain ESM, pdf-lib 1.17, server only): `PDFParser.forBytesWithOptions` with `throwOnInvalidObject`, and `context.assign` wrapped so every copy of a duplicated object is walked; refuses encryption and any parse error; walks every definition, indirect object (object-stream members included) and trailer value; refuses a reference to an object it never parsed, a dictionary key `JS`, `JavaScript`, `AA`, `Launch`, `GoToR`, `GoToE`, `SubmitForm`, `ImportData`, `RichMedia`, `EmbeddedFile(s)`, `XFA`, `Thread`, `Sound`, `Movie`, `Rendition` or `Encrypt`, an action dictionary whose `/S` is JavaScript, Launch, GoToR, GoToE, SubmitForm, ImportData, Thread, Sound, Movie, Rendition or RichMediaExecute, and an `/OpenAction` that is not a destination array (click-only link actions such as URI and GoTo are allowed); pages are `getPageCount()`, 1 to 20. The stored body is the original bytes. Deployment tracing: `pdf-lib` is in `serverExternalPackages` and `pdf-scan.ts` imports it once so the tracer ships it (`docs/dev/deploy.md`). Left for phase H: PDF metadata is kept |
| `prescriptions/validity.ts` | `isRxValidOn(rx, at)`, `addCalendarMonthsIst`, `RX_VALIDITY_MONTHS = 6`, `istMidnight(ymd)` (a day's 00:00 IST instant; `RangeError` for a malformed or impossible date), `istDay(at)`, `rxEnd(rx)` (the exclusive end: `min(validUntil, rxDate + 6 months)`) |
| `prescriptions/review.ts` | pure: the status and reject-reason lists, the patient declaration text and version, `RxApproveInput` and `RxRejectInput`, and `reviewRx` (approve only from pending; reject from pending, or from approved as a revoke; a reject's `set` carries no dates, so an approved Rx keeps them; rejected is final; an unknown status is `invalid_transition`), `rxView` (the customer list item: under review, approved, expired or rejected, with IST days) |
| `prescriptions/prescriptions.ts` | the `prescriptions` and `rx_staging` collections and their indexes (`stagingId_unique`: partial unique on `stagingId`, one record per slot); `RxDoc`, `StagingDoc`, `RxCreateBody`, `RX_UPLOAD_LIMITS`; `createStaging`, `peekStaging`, `claimStaging` / `releaseStaging` / `consumeStaging` (a 30 s lease, so one finish at a time; release and consume are fenced to the claim that wrote the lease, so an overrun finish cannot end a newer finish's lease), `takeStaging` (single use), `insertRx`, `listRxForUser`, `getRxForUser` and `getRxByStaging` (ownership in the filter), `applyRxReview`; `RxDoc.lockRev` (absent means 0) is bumped only by `applyTransition`'s Rx lock |
| `prescriptions/upload.ts` | `startRxUpload`: the IP limit, then the user limit, then a staging slot (`mode` is `client-token` on Blob, else `direct`). `finishRxUpload`: re-parses its body; leases the slot (`claimStaging`, 30 s, so the re-encode and final put run once at a time: a concurrent or repeat finish gets `busy`); reads, checks (`checkRxFile`, PDFs included) and stores the final file `rx/<uid>/<rxId>.<ext>`; then one transaction (majority write and read concern) takes the slot, inserts the record (with its `stagingId`) and appends the `rx.upload` audit row, so they exist together or not at all and an aborted transaction leaves the slot free for a retry. A `busy` PDF check returns early and keeps the staged file for a retry; a refusal consumes the slot; an unknown commit result always keeps the final file, and a read-back that finds the record counts as success, otherwise it rethrows (`isUnknownCommit`, exported, lets the finalise route answer a retryable 500); the staged file is deleted afterwards best-effort; a final put that already landed with the same SHA-256 counts as success; idempotent by slot: when the slot is already used (or a concurrent finish took it, or the insert hits `stagingId_unique`), the owner's record for that `stagingId` is returned as `{ ok: true, rx, replay: true }`, else `upload_expired` |

## Collections and indexes

| Collection | `_id` | Indexes (name) | Written by |
| --- | --- | --- | --- |
| `products` | ObjectId | `slug_unique`, `category_active_sortOrder`, `familySlug_active` | seed |
| `categories` | ObjectId | `slug_unique` | seed |
| `rate_limits` | the limiter key | `expiresAt_ttl` | `hitRateLimit` |
| `otp_challenges` | `<channel>:<value>` (one live challenge per identifier) | `expiresAt_ttl` | `issueOtpChallenge`, `verifyOtpChallenge`, `checkOtpChallenge` (refunds a matching check's attempt) |
| `users` | ObjectId | `phone_unique`, `email_unique` (both partial) | `findOrCreateUserByIdentifier` (sign-up `name` and `consents` on insert only), `setUserRole`, `addAddress` (the `addresses` array, at most 10); lookups filter `{ $eq, $type: "string" }` so the partial indexes apply |
| `sessions` | SHA-256 of the token | `expiresAt_ttl`, `userId_1` | `createSession`, `resolveSession`, `revokeSession` |
| `carts` | the user's ObjectId | none | `mutateCart` (through `service.ts`) |
| `audit_logs` | ObjectId | `at_desc`, `actorUserId_at_desc`, `dedupeKey_unique` (partial on a string) | `appendAudit` |
| `prescriptions` | ObjectId | `userId_createdAt_desc`, `status_createdAt` (the pharmacist queue, oldest first), `stagingId_unique` (partial unique, one record per slot) | `insertRx` (the upload service), `applyRxReview` (a conditional update on the status it was read in) |
| `rx_staging` | base64url of 16 random bytes (22 chars) | `expiresAt_ttl` (TTL 0; a slot lives 15 minutes) | `createStaging`, `takeStaging` (single use) |
| `dev_outbox` | `mock_<uuid>` | `expiresAt_1` (TTL 24 h), `to_1_createdAt_1` | mock SMS and email |
| `dev_fake_gateway` | `order_fake_<uuid>`, `pay_fake_<uuid>`, `rfnd_fake_<hash>` | `expiresAt_ttl` (TTL 24 h), `type_1_orderId_1_createdAt_1` | the fake payment gateway's orders, payments and refunds |
| `orders` | ObjectId | `number_unique`, `userId_idempotencyKey_unique`, `userId_createdAt_desc`, `status_updatedAt`, `payment_gatewayOrderId_unique` (partial on a string), `rxId_status`, `payment_paymentId` (partial on a string) | `insertOrder` (`rev` 0), `applyTransition`; every later write `$inc`s `rev` (the order's version) and sets `updatedAt` |
| `webhook_events` | `x-razorpay-event-id`, or the SHA-256 hex of the raw body | `receivedAt_ttl` (TTL 90 days from the first delivery) | `claimEvent`, `finishEvent` |
| `counters` | `order-number:<YYMM>` | none | `nextOrderNumber` |

Rate-limit keys: `otp-send:ip:<bucket>` (20/h), `otp-send:id:<channel>:<value>` (3/10 min),
`otp-verify:ip:<bucket>` (60/h), `otp-verify-fail:<channel>:<value>` (10/24 h), `cart:user:<userIdHex>` (120/min), `cart-quote:ip:<bucket>` (60/min),
`rx-upload:ip:<bucket>` (30/h) then `rx-upload:user:<userIdHex>` (10/h) per staging slot, `rx-file:user:<userIdHex>` (120/h), `account:user:<userIdHex>` (60/h, address POST), `orders-place:user:<userIdHex>` (20/h, `POST /api/orders`), `orders:user:<userIdHex>` (60/h, order cancel, re-order, pay and verify; used from O9 on).

## Request flow

A mutation, for example `POST /api/auth/otp/verify`:

1. `withErrors` wraps the handler: an `HttpError` becomes `{ error, retryAfterSec? }` with its
   status and `Retry-After`; an `EnvError` becomes 500 `server_misconfigured`; anything else 500
   `internal_error`. Only the error name is logged. Next's control flow is rethrown (`unstable_rethrow`).
2. `assertSameOrigin(req)`: `Origin` must equal the request's origin or `APP_URL`'s (403
   `bad_origin`; a missing or `null` Origin is refused).
3. `readJson(req, Schema)`: 415 unless `application/json`, 413 over 16 KB, 400 `invalid_json` or
   `invalid_request`.
4. The service function gets primitives only: `ipBucket(clientIp(req))` (from `x-real-ip`; IPv6
   by /64), `readSessionToken(req)`, `getDeps().now()`.
5. The route maps the result to `jsonResponse` (`Cache-Control: no-store`) and `Set-Cookie`.

**OTP send** (`sendOtp`): normalise (400 `invalid_identifier`) → resend cooldown (429
`resend_cooldown`, spends no budget) → 20/h per IP → 3/10 min per identifier (429
`rate_limited`) → issue → deliver; a failed delivery deletes the challenge (503
`delivery_failed`). Success is `{ ok: true, resendAfterSec: 30 }` whether or not an account
exists.

**OTP verify** (`verifyOtpAndLogin`): normalise → 60/h per IP → peek the 10-per-24 h failure cap
(429 `too_many_attempts`) → spend an attempt atomically and compare in constant time
(`spendAndCompare`; with `signup` a match flips `consumedAt`, `verifyOtpChallenge`; without it a
match refunds the attempt, `checkOtpChallenge`) → only a mismatch on a live challenge hits the
failure counter → only after a match, without `signup`, look up the user (`findUserByIdentifier`):
an unknown identifier answers 409 `signup_required` with no user, session or audit row, leaving the
code for one later login with `signup`; a known one has the code consumed → find or create the user
(a new one gets `name` and `consents` from `signup`) → revoke any presented session → create a
session → clear the failure counter → audit `auth.login` (a failed counter reset or audit write is
logged by error name and never fails the login). Every code-check failure (unknown, expired,
consumed, exhausted or mismatched code, or a bad identifier) is 400 `invalid_code`, for unknown and
known identifiers alike; the per-IP limit is 429 `rate_limited` and the lockout 429
`too_many_attempts`, both with `Retry-After`. A 409 keeps the code's original 5-minute expiry and
its attempt budget (mismatches before and after it count toward the 5), and a resend replaces the
challenge, so the held code stops working.

**Sign-up consent** (`SignupInput`, strict): `name` (trimmed, 2–80 characters, at least one letter,
and no Unicode control, format or default-ignorable character such as a zero-width space, a bidi
override or a Hangul filler, since names show in staff views and emails; only a zero-width joiner or
non-joiner with a letter or mark on both sides is allowed, for Indic spellings), `adult: true`,
`termsPrivacy: true` and `marketing` (a boolean; the UI leaves it off). A new user stores them as
`name` and `consents = { channel, termsPrivacy: { version, at }, adult: { at }, marketing: {
optedIn, at } }`, where `version` is `CONSENT_VERSION` (`POLICY_VERSION` in `src/config/site.ts`,
today `2026-11-17`) and `channel` is the OTP channel verified. They are written on insert only;
bumping `POLICY_VERSION` does not yet ask existing users again.

**Session resolution** (`getAuth`): read the 43-character token from the cookie → look up by its
hash → refuse if idle or absolute expiry has passed (and delete it) → touch at most once per
60 s → load the user fresh (a missing user is unauthenticated). `requireRole` also needs
`session.kind === "staff"`.

## Providers container

`getDeps()` builds once per process from env. If the SMS, email or payment provider is a mock
(`mock`, `fake`) and `isMockForbidden()` holds, it throws "Mock providers are not allowed in
production". `PAYMENTS_PROVIDER=razorpay` builds the adapter (all three `RAZORPAY_*` keys, else an
`EnvError` naming the first missing; a `rzp_test_` key throws only when `isMockForbidden()` and
`SITE_CONFIG.onlinePayments` are both true) and `none` builds a gateway that fails every call with
`payments_disabled`; `none` is not a mock. The other real providers (`msg91`, `resend`) are accepted by
the env schema but throw "not implemented yet" until the N phase builds them.

`getDeps().files` (`providers/file-store.ts`, `createFileStore`) is resolved on **first use**, so a
mis-set `FILE_STORE` fails only file access, with an `EnvError` that names the cause, and never
OTP login or search. It refuses `memory` and the dev disk store `local` wherever mocks are
forbidden, and whenever `VERCEL_ENV` is set, because memory and disk files do not persist across
Vercel functions. `FILE_STORE=blob` needs `BLOB_READ_WRITE_TOKEN` (an `EnvError` on first use)
and imports `@vercel/blob` only then, so routes that never touch files never load the SDK.
Every `FileStore`:
- has a `kind`;
- checks keys with `assertSafeKey` (`^[a-z-]+(/[A-Za-z0-9_-]+)+(\.(webp|pdf))?$`) and content
  types with `assertStoredType` (`image/webp`, `application/pdf`, `application/octet-stream`);
- never overwrites: a put to an existing key throws `FileExistsError`. The Blob SDK retries puts
  internally, so a put that landed but lost its response comes back as `FileExistsError`: R4/R5
  treat it as success only after reading the key back and checking its SHA-256, or retry with a
  new id;
- throws `FileTooLargeError` past `get`'s `maxBytes`, which defaults to `DEFAULT_MAX_READ_BYTES`
  (8 MiB, the prescription cap).

Tests swap parts with `setDepsForTests({ now, sms, … })` and restore with `resetDepsForTests()`.

## Orders and prescriptions

- `transition(order, event, { at, by })` returns `{ ok, to, entry, effects }` or
  `{ ok: false, error }`. Edges, actors, guards and effects (`refund`, `flag_refund`,
  `unflag_refund`) are listed in
  [AGENTS.md](../../AGENTS.md#business-invariants-never-break-these). It is pure:
  `applyTransition` (`orders/orders.ts`) reads the Rx and decides inside one transaction, then
  writes a conditional update on `{ _id, status, rev }` as read (`$inc: { rev: 1 }`) and its
  audit row in it. Confirm, pack and ship lock the Rx in the same step as they read it
  (`lockRev`), so a revocation and a transition never both commit on the same Rx state. Only
  the store, `orders/orders.ts`, writes `orders` (`orders/order-writers.test.ts`; later order
  modules write through it), so every write bumps `rev`.
- `isRxValidOn(rx, at)`: approved, `rxDate` set, and `rxDate ≤ at < min(validUntil, rxDate + 6
  calendar months in IST)`. The R phase stores `rxDate` as IST midnight through a helper
  (`istMidnight`, carried in `docs/decisions/phase-ca-ledger.md`).
- `nextOrderNumber(now)`: `$inc` on `counters/order-number:<YYMM>` (IST month), formatted
  `AAR-YYMM-NNNNN`.

## Caching

**Now (since #60, #68):** Cache Components and `partialPrefetching` are on (`next.config.ts`:
AVIF/WebP, `images.qualities` 70/75/85). Every GET handler's first statement is
`await connection()`, then `requireDevRoute()` in `src/app/dev/**`; `export const dynamic`,
`revalidate` and `fetchCache` are banned (`src/server/route-config.test.ts`). Int tests mock
`connection()` and `next/cache` through `tests/helpers/next-mocks.ts`.

**Since #68 (pages read these from UI Task 9):**
- Catalogue reads go through `'use cache'` wrappers in
  `src/lib/catalogue/cached.ts`, tagged `catalogue` (plus `catalogue:<kind>:<slug>` for a valid slug), with `cacheLife("hours")` as a backstop.
- `revalidateCatalogue()` calls `revalidateTag("catalogue", { expire: 0 })`, so the next request
  after an MRP, photo, active or category write shows the new value. Phase D's admin writes must
  call it; so does the dev-only `POST /dev/catalogue/revalidate`. A direct DB edit needs a redeploy.
- Pages prerender from the DB at build time, so every Vercel scope needs a reachable, seeded
  database at build; an empty catalogue throws `CatalogueEmptyError` and fails the build.

**Session route:** `GET /api/auth/session` (#107) is the header's auth source: always 200 with
the public user or `null`, `no-store`. `AccountPill` reads it after hydration, and the login flow
calls it (`fetchSession`) after a verify that ended in a network error.

**Design notes:**
- Header auth state is fetched after hydration from `GET /api/auth/session` (the header's
  `account` slot, `AccountPill`), so pages stay static.
- Product images are content-hashed, so the CDN can cache them forever.

**Client imports (now):** components (`src/components/**`) and the client-safe `src/lib/**`
modules import at runtime from `src/server/**` only the pure `catalogue/pricing.ts`,
`catalogue/cart-totals.ts`, `catalogue/search.ts`, `catalogue/order.ts` and `cart/rules.ts`; anything else from there is a statement-level
`import type` (`src/components/server-imports.test.ts`). The server-only
`src/lib/catalogue/cached.ts` and `errors.ts` are exempt by name, and must never be imported by a
`"use client"` module (the test sees direct imports only); a new server-only `src/lib` file joins
that list.
