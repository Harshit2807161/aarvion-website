# Phase P (Customer Account) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `/account`: a tab rail over Profile, Addresses, Orders, Prescriptions and Privacy. A customer can edit their name, add or change their phone or email with an OTP (keeping at least one verified channel), edit, delete and set a default address, turn marketing messages on or off, see what they consented to, download their data, request deletion and sign out. The phase then takes `/account` out of `PENDING_ROUTES`, so the H4 gate can pass. It has 12 tasks, each at most 400 changed lines.

**Architecture:**
- **Server first.** Four server-only tasks extend what exists: `src/server/account/profile.ts` (name and marketing consent), `addresses.ts` (O3's book gains edit, delete and default), purpose-bound OTP challenges in `src/server/auth/otp.ts`, and `src/server/account/channels.ts` (send and verify a code that links or replaces a channel). Every account route goes through one helper, `withAccountUser`, which handles Origin, the session, the refresh cookie, the shared rate limit and error mapping.
- **One route per section.** The pages are `/account` (Profile), `/account/addresses`, `/account/orders` (O19), `/account/prescriptions` (R7) and `/account/privacy`. Each renders the server component `AccountShell current="…"`: the Operate band, a `nav` rail of links styled as the prototype's `.tabs`, H6's `SignOutButton`, and the section. Each section body is a client component behind its own `lazy()` loader and a leaf Suspense, the `RxPageLoader` pattern. Per-user data loads after hydration, and nothing under `src/components/account/**` is imported by the shared chrome. So the account pages add no bytes to `/` or `/product/*`.
- **The Privacy section** reads consents from `GET /api/account/profile` and only calls H8's export route and H9's deletion-request routes. P builds no privacy logic of its own.

**Tech Stack:** Next.js 16.4 App Router (Cache Components on), React 19.3, TypeScript 6.0 strict, `mongodb` 7.9 (`withTransaction` on the replica set) + zod 4.6, Vitest 5 (`unit`, `ui`, `int`), Playwright 1.65.

**Spec:**
- `docs/requirements.md` (the authority; there is no separate spec):
  - §4 sitemap (`/account`: Profile · Addresses · Prescriptions · Orders · Privacy);
  - §5.2 ("The customer can later add and verify the other channel in their profile"; OTP 6 digits, 5 minutes, 5 tries, resend after 30 s);
  - §5.3 (name, verified mobile, verified email, "each changed only via OTP", date of birth and gender optional; address book: up to 10 with one default; "Privacy: download my data, request account deletion");
  - §5.6 (order list);
  - §9 security (rate limits on login);
  - §10 DPDP (marketing opt-in separate and off by default; data download and deletion).
- `docs/plan/project-plan.md`, the phase row **A** ("profile and channel linking; address book") and the data model (`users`: phone/email, verified flags, addresses, consents).
- `docs/handoff.md`:
  - "What is next", row **P**: track an order, profile, addresses, marketing opt-out, data download and deletion, Sign out, and the K+R carries;
  - deploy blocker 6.
- `docs/decisions/rulings.md`. Every "P1" carry is placed below or ruled on:
  - UI ("`/account` and `/account/prescriptions` … until … P1");
  - K+R (the RxPage shell; max-merge with KR8 M7);
  - O (the address book's edit and delete; `/account/orders` in the tab rail);
  - N (no transactional opt-out; P1 owns a per-channel preference);
  - D (`users.status`; deletion stays with P1);
  - H (the `PENDING_ROUTES` gate; H6 `SignOutButton` "exported for P1").
- `docs/owner/copy-approvals.md`: "Still to write, in P1 with the sign-out action".
- The "After this plan → P1" lines of the O, N, D and H plans, and the H plan's "Interfaces relied on from P1".
- The approved prototype: `design/prototype/pages/account.html` (states `account-profile`, `account-addresses`, `account-prescriptions`, `account-orders`, `account-privacy`), its script `initAccount()` in `design/prototype/js/flows.js` (copy, focus and toasts), and the styles in `design/prototype/css/flows.css` 255–260 and 712–834.
- `docs/dev/architecture.md`, `AGENTS.md` "Business invariants".
- Code at `main` 361cf86 (#330).

**Task ids.** This plan's tasks are **P1–P12**. Older documents say "P1" for the whole account phase. Read each of those as this plan: the work they carry is placed task by task below. O, N, D and H task numbers are those plans' numbers.

## Global Constraints

Every Global Constraint of the Phase O plan applies (and through it the K+R plan's): branching, Conventional Commits with **no `Co-Authored-By` trailer and no "Generated with" line**, the merge gate, the Definition of done, Time, Atomicity, Indexes, Inputs, Logs and messages, Secrets, Client imports, Copy, Accessibility/CSS/hydration and Budgets. The ones P tasks touch are restated here:
- **≤ 400 changed lines per PR** (`pnpm pr-size origin/main`), Markdown included. Only `docs/superpowers/**`, `docs/decisions/**`, the lockfile, `data/**`, `public/**`, binaries and `// @generated shadcn` files are excluded. Over the cap, split at the seam the task names, onto a fresh branch from `origin/main`. Never trim tests or meaningful docs to fit.
- **Definition of done:** write the tests first. Then `pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:int && pnpm build`, then `pnpm db:up && MONGODB_DB=aarvion_e2e pnpm db:indexes && MONGODB_DB=aarvion_e2e pnpm seed && pnpm test:e2e`. Each PR also carries:
  - a `CHANGELOG.md` line under `## [Unreleased]` ending with the PR number;
  - `docs/dev/**` updated (in `architecture.md`, only your own files' bullets and rate-limit keys);
  - new strings listed in `docs/owner/copy-approvals.md` under "Phase P: account";
  - a ruling in `docs/decisions/rulings.md` for any rule that changes.
- **Routes:** every `/api/account/**` handler goes through `withAccountUser` (Task P1). Mutations check `assertSameOrigin`, and every GET's first statement is `await connection()`. Responses use `jsonResponse` (`no-store`) and carry `sessionRefreshHeaders(auth)` on every answer once the session is read, error answers included. No route exports `dynamic`, `revalidate` or `fetchCache`.
- **Personal data:** a name, phone, email, address or OTP is never logged, audited or put in an error message, and is never returned to anyone but its owner. Audit `meta` holds a channel name, a field name or a flag only. Logs go through H3's `log` once it is on `main`; until then, error names only.
- **Ownership:** every account read and write filters on the session's `user._id`. An id from a URL that is not 24 lowercase hex characters, or is not in the caller's own book, answers 404 `not_found`, the same as a missing one.
- **Atomicity:** an address write is one pipeline update on the user document, with user text through `$literal`. A channel write and its audit row share one `withTransaction`. Never read and then write unconditionally.
- **Budgets:** the product (169,900 B) and home (174,150 B) first-load JS ratchets in `e2e/budgets.spec.ts` stay exactly as they are and must pass. Account code lives in `src/components/account/**` and loads only on `/account/**`. `ROUTES` (first-load) gains no key in this phase, because account-only paths live in `ACCOUNT_ROUTES`.
- **Accessibility:** there is exactly one live region (`#live`). Account code speaks through `announce()` or `toast()` and adds no `aria-live` of its own. Two or more invalid fields get an `ErrorSummary`. Targets are at least 44 px. Focus after every action is stated in the task. Motion is `transform` and `opacity` only, and static under reduced motion.
- **CSS:** one new file, `src/styles/account.css`, imported into `layer(components)` by `src/app/globals.css`. It is ported from `flows.css` with the prototype's class names. No selector repeats one in another file (`css-hygiene.test.ts`; `.tab-head` already lives in `rx.css`). Use `var(--color-line-strong)`, never `var(--line-strong)`.
- **Copy:** prototype strings are used verbatim. Every string lives in `src/components/account/account-copy.ts` (`ACCOUNT_COPY`), with each new one commented `// NEW: awaiting owner approval`. The OTP errors and waits reuse `LOGIN_COPY` and its wait-words helper from `src/components/auth/login-copy.ts`. `findClaims` runs on every new section's rendered text.
- **Model split (owner, 2026-11-29):** Opus for P3 and P4 and their reviews (authentication and account takeover). Sonnet for the rest.

Business values, used verbatim:
- **Name:** `PersonName` (`src/server/auth/login.ts`): trimmed, 2–80 characters, at least one letter, no hidden characters.
- **Channels:** phone through `normalizePhone` (`+91` and 10 digits starting 6–9); email through `normalizeEmail` (lowercase, at most 254). OTP: 6 digits, valid 5 minutes, at most 5 tries per challenge, resend after 30 s (`OTP_TTL_MS`, `OTP_MAX_ATTEMPTS`, `OTP_RESEND_COOLDOWN_MS`).
- **Challenge keys:** login `<channel>:<value>` (unchanged); link `link:<userIdHex>:<channel>:<value>`.
- **Rate limits:**
  - `account:user:<userIdHex>`: 60 an hour, shared by every account mutation, including O3's address POST;
  - `account:link-send:user:<userIdHex>`: 5 an hour;
  - `account:link-fail:user:<userIdHex>`: 10 wrong codes per 24 h, peeked before the check and hit on a mismatch;
  - shared with login: `otp-send:ip:<bucket>` (20/h), `otp-send:id:<channel>:<value>` (3/10 min) and `otp-verify:ip:<bucket>` (60/h).
- **Addresses:** `ADDRESS_LIMIT = 10`; exactly one default whenever the book is not empty.
- **Audit actions (new):** `account.profile`, `account.marketing`, `account.channel_add`, `account.channel_change`.
- **Link email:** subject "Your Aarvion verification code"; text "`<code>` is your Aarvion verification code. It expires in 5 minutes. Aarvion staff will never ask you for this code." The SMS uses N's DLT `otp` template unchanged.
- **New copy awaiting owner approval** (it all goes in `ACCOUNT_COPY` and the copy list):
  - band title "Your account";
  - signed out: "Sign in to see your account" and "Sign in";
  - "Loading your account…";
  - load failure "We couldn’t load this. Check your connection and try again." and "Try again";
  - "Add mobile";
  - toasts "Mobile number added and verified" and "Email changed and verified", and the suffix " We signed you out on other devices." after a change;
  - "That’s already your number." and "That’s already your email.";
  - "This number is linked to another Aarvion account." and "This email is linked to another Aarvion account.";
  - "Enter your full name, at least 2 letters.";
  - "No saved addresses yet";
  - "This address was already removed.";
  - "Your address book is full, so the address couldn’t be put back.";
  - "What you agreed to";
  - "Terms of Use and Privacy Policy (version <v>), accepted <d MMM yyyy>";
  - "You confirmed you are 18 or older on <d MMM yyyy>";
  - "Not recorded";
  - "Download a copy" and "Preparing your file…";
  - "You can download your data 5 times a day. Try again in <wait>.";
  - "We couldn’t prepare your file. Please try again.";
  - the deletion dialog: "Delete your account?", "We’ll review your request and finish it within 30 days. You can keep using your account until then.", "Request deletion" and "Keep my account";
  - deletion status: "Deletion requested on <d MMM yyyy>. We’ll finish it within 30 days.";
  - deletion refused (open orders): "We couldn’t delete your account because an order is still open. Ask again once it’s delivered or cancelled.";
  - deletion refused (other): "We couldn’t delete your account. Contact us for help.";
  - cart: "You’ve been signed out. Sign in again to see your cart."

## Review Focus

1. **A customer links a phone or email that already belongs to another account, or two accounts link the same free identifier at the same moment.** Expected: before a correct code, the answers are identical to a free identifier (no existence oracle). After it, 409 `identifier_taken`, and neither account changes. In a race, exactly one account gets it. Test: Task P4 (identical send bodies for a free and a taken number; correct code → 409; two parallel verifies → one 200 and one 409).
2. **A code used for the wrong purpose:** a login code sent to `/api/account/channels/verify`, a link code sent to `/api/auth/otp/verify`, or user C's session presenting user A's link code. Expected: `invalid_code` each time, and nothing is linked or logged in. Tests: Task P3 (scope isolation in the store) and Task P4 (through the routes).
3. **Address writes collide:** a delete of the default and a set-default in parallel; an edit of an address deleted in another tab; a checkout whose chosen address was just deleted. Expected: a non-empty book always has exactly one default; the edit answers 404 and the page says so; placed orders keep their snapshot, and placement answers O6's `address_not_found`. Tests: Task P2 (20 parallel rounds with the invariant after each; an order's snapshot survives the delete); Task P8 (404 on edit → "This address was already removed.").
4. **A shopper is signed out in another tab (or the session expires) while an account page shows personal data** (patient names, addresses, a phone). Expected: when the tab comes back to the front, the data is gone and the sign-in panel shows. Tests: Task P5 (`useSignedOutWatch` and `RxPage`); Task P11 (two tabs, e2e).
5. **A stolen or shared session changes the phone.** Expected: every other session of the account ends, the current one stays, and one audit row names the channel and never the value. Signing in with the old phone now starts a new account; it does not reach this one. Test: Task P4.

## Decisions taken in this plan (rulings; override any)

Each line is "Ruling: what — why — cost if wrong". They are copied into `docs/decisions/rulings.md` ("Phase P plan (provisional)") in the docs PR that commits this plan. All are provisional and await the owner. Where one changes an earlier ruling, the later line wins.

**Structure**
- Ruling: one route per section (`/account`, `/account/addresses`, `/account/orders`, `/account/prescriptions`, `/account/privacy`). The rail is a `nav` of links with `aria-current="page"`, styled with the prototype's `.tabs`/`.tab` — not ARIA tabs on one page — R7 and O19 already ship separate routes, each section stays its own lazy chunk, Back and deep links work, and moving between pages is navigation, not a tab widget — cost if wrong: one client page with ARIA tabs that hosts the five bodies.
- Ruling: the rail has five entries in the prototype's order (Profile, Addresses, Prescriptions, Orders, Privacy). Privacy holds the consents view, the marketing switch, export and deletion — the prototype has the Privacy tab, and the H plan expects one — cost: none.
- Ruling: there is no `account/layout.tsx`. Each page renders the server component `AccountShell current="…"` — a layout cannot know the active section without `usePathname` in a client component, while a prop costs no JS — cost: five page files repeat a one-line shell.
- Ruling: the band title is the static "Your account", not the prototype's "Hello, <first name>". The signed-in phone and email show in Profile — the shell stays static, with no session fetch on every account page — cost if wrong: a small client greeting in the band later.
- Ruling: the rail shows no counts (the prototype's `.num`) — counts need three list fetches on every account page — cost: cosmetic.
- Ruling: account-only paths live in `ACCOUNT_ROUTES` (`src/components/account/account-routes.ts`), not in `ROUTES`, which ships in every page's first-load JS with about 300 B of headroom. Sections not built yet go into `PENDING_ROUTES`, which only server code and tests import, and each building task removes its own entry — cost: two route maps to search.

**Sign out and session**
- Ruling: H6's `SignOutButton` sits once, under the rail, on every account page. It replaces H6's placement in the `/account/prescriptions` page head, and it shows even to a signed-out visitor — one consistent place, and it includes the prototype's Profile placement — cost: a signed-out visitor sees "Sign out", which simply goes home.
- Ruling: R7 M6 (the Rx list stays on screen after sign-out) is closed in two ways. In the same tab, H6's full `location.assign("/")` does it. In other tabs, `useSignedOutWatch` re-asks the session when the tab comes to the front or gains focus, and drops the section's data on `out`. Every account body, `RxPage` included, uses it — cost: one session request per wake-up of an account tab.
- Ruling: KR8 M7 is accepted with no code. A tap made before `CartSync` mounts, in a fresh signed-in tab, stays max-merged — the fix would replay taps from the first-load cart store, and the ratchets have about 300 B — cost: a rare stepper jump from 1 to the server quantity, with no message.
- Ruling: when a signed-in cart call answers 401, `CartSync` announces "You’ve been signed out. Sign in again to see your cart." The cart is not cleared on the server (it returns at the next sign-in), so the copy list's example "your cart was cleared" would be untrue — cost: one issue kind in the first-load store (tens of bytes), checked by `budgets.spec.ts`.

**Profile and channels**
- Ruling: date of birth and gender (§5.3, both optional) are not collected in v1 — no feature uses them, and the DPDP Act asks for data minimisation — cost if wrong: two optional fields, one form row and two export fields.
- Ruling: link codes are bound to their purpose and to the user. The challenge key is `link:<userIdHex>:<channel>:<value>`, beside login's `<channel>:<value>`. A login code cannot link, a link code cannot sign in, and another session cannot use the code — cost: a small refactor of `otp.ts`, with defaults that keep every login caller unchanged.
- Ruling: a channel can be **added or replaced**, never removed, in v1. The write sets the new value and its `…VerifiedAt` together and unsets nothing, so at least one verified channel always remains — §5.3 says "changed only via OTP", and a removal action would give a stolen session a short path to taking over the account — cost if wrong: one route, refused when it would remove the last verified channel.
- Ruling: changing a channel needs only the code sent to the **new** identifier, with no step-up code to the current one. The session is the authority, as in the prototype's flow — cost: a stolen session can move the account to the thief's phone. Mitigation: the change ends every other session and is audited.
- Ruling: a successful add or change revokes every other session of the user (`revokeOtherSessions`) and keeps the current one — cost: the customer signs in again on their other devices.
- Ruling: sending a code answers the same for a free or a taken identifier. Only after a correct code does verify say `identifier_taken` (409), the same rule as login's `signup_required`. There is no account merge in v1 — cost if wrong: a customer with two accounts asks support to merge them.
- Ruling: an identifier the customer replaces is released, so signing in with the old phone afterwards creates a new account — we do not keep an identifier its owner gave up — cost: none.
- Ruling: the link SMS uses N's registered DLT `otp` template ("…your Aarvion login code…"), and only the email says "verification code" — DLT templates are registered word for word, and a new one is an owner registration — cost: an SMS that says "login code" while linking.
- Ruling: linking has its own limits, 5 sends an hour and 10 wrong codes a day per user, on top of the shared OTP IP and identifier limits — a signed-in account must not become an SMS pump to many numbers — cost if wrong: one constant each.
- Ruling: name, marketing and channel changes are audited (`account.*`, with a channel name or a flag only). Address edits are not, matching O3's adds — cost: none.
- Ruling: after a name change, the header pill's initial updates on the next page load — no new event in the first-load chrome — cost: cosmetic.

**Addresses**
- Ruling: an edit replaces every field (`AddressInput`) and keeps `id`, `createdAt` and the default flag. `makeDefault: true` moves the default; `false` never unsets it — cost: none.
- Ruling: deleting the default makes the newest remaining address the default, in the same update. The UI follows the prototype and shows no "Remove" on the default card unless it is the only address — cost: none.
- Ruling: "Undo" after "Remove" re-adds the address as a new one (a new id) through O3's `addAddress` — orders hold snapshots, so the id does not matter — cost: Undo fails, and says so, if the book filled up in between.
- Ruling: the add and edit form is O15's `AddressForm` (`src/components/checkout/address-form.tsx`), reused — cost if wrong: P8 adds `initial` and `submitLabel` props to it in its own PR.

**Privacy**
- Ruling: there is no per-channel or transactional opt-out. N's ruling stands, and the Privacy section shows the prototype's line "Sign-in codes and updates about your orders are always sent." — cost if wrong: a preference field and one check in N's `resolveDestination`.
- Ruling: the marketing switch writes `consents.marketing = { optedIn, at }`, with `at` changing only when the value changes. A user with no consent record (staff added by hand, accounts from before #173) sees "Not recorded" and no switch — cost: such a user cannot opt in from the page.
- Ruling: the consents view is read-only: the Terms and Privacy version and date, and the 18+ date. Withdrawing the Terms means asking for deletion — cost: none.
- Ruling: "Download a copy" fetches H8's export and saves it through a temporary object URL, so a 429 or an error shows on the page rather than as a downloaded error file. This replaces the prototype's "We’ll text a download link" (H made the export immediate) — cost: new copy.
- Ruling: deletion is confirmed in a dialog, and its status comes from H9's `GET`. There is no SMS confirmation (no DLT template), which replaces the prototype's "We’ll confirm by SMS" — cost: the customer checks the page for progress.
- Ruling: what the export contains (orders, notifications, D's returns) and what an erase removes (`rx/<userId>/` files, the `carts` document) belong to H8 and H9. P only links to them. This closes those "P1" carries from K+R, O, N and D — cost: none.

**Process**
- Ruling: P3 and P4 (authentication) run on Opus with Opus reviews, and everything else on Sonnet — the owner's model split — cost: none.

## Owner gates (not agent tasks)

| # | Gate | Blocks |
| --- | --- | --- |
| PG1 | Approve or replace the new copy listed in Global Constraints (in `docs/owner/copy-approvals.md`, "Phase P: account") | launch |
| PG2 | Confirm or override the rulings above, especially: no date of birth or gender, no channel removal, the fresh-sign-in step-up before adding or changing a channel (the P4 ruling, which replaced "no step-up code"), and no transactional opt-out | — |

## File Structure

```
src/server/account/respond.ts       withAccountUser (P1)
src/server/account/profile.ts       ProfileView, getProfile, updateName, setMarketingConsent (P1)
src/server/account/addresses.ts     + updateAddress, deleteAddress, setDefaultAddress (P2)
src/server/auth/otp.ts              ChallengeScope, challengeKey; scoped issue/verify/check/cooldown/cancel (P3)
src/server/auth/deliver.ts          deliverOtp(id, code, purpose) (P3, extracted from login.ts)
src/server/auth/sessions.ts         + revokeOtherSessions (P4)
src/server/account/channels.ts      sendChannelCode, verifyChannelCode (P4)
src/server/audit.ts                 + account.* actions (P1)
src/app/api/account/profile/route.ts                  GET, PATCH (P1)
src/app/api/account/consents/marketing/route.ts       PUT (P1)
src/app/api/account/addresses/[id]/route.ts           PUT, DELETE (P2)
src/app/api/account/addresses/[id]/default/route.ts   POST (P2)
src/app/api/account/channels/{send,verify}/route.ts   POST (P4)
src/components/account/  account-routes.ts account-copy.ts account-shell.tsx sign-in-panel.tsx
                         use-signed-out-watch.ts (P5); account-api.ts profile-page.tsx profile-loader.tsx (P6);
                         channel-row.tsx (P7); addresses-page.tsx addresses-loader.tsx (P8);
                         privacy-page.tsx privacy-loader.tsx delete-dialog.tsx (P9)
src/app/(store)/account/page.tsx (P6)  addresses/page.tsx (P8)  privacy/page.tsx (P9)
src/app/(store)/account/{prescriptions,orders}/page.tsx   wrapped in AccountShell (P5)
src/styles/account.css              (P5, extended by P6–P9)
src/lib/cart/store.ts user-mode.ts, src/components/cart/cart-sync.tsx   signed_out issue (P10)
e2e/account.spec.ts                 (P11)
```

No new collection and no new index. `users` gains no field: P writes `name`, `phone`, `email`, `phoneVerifiedAt`, `emailVerifiedAt`, `consents.marketing` and `addresses`, all of which exist. H10's `PERSONAL_DATA` inventory needs no change.

**Interfaces relied on from Phase O** (names as in the O plan; if one differs at merge time, the P task adapts and records it in its PR):
- O3 (on `main`): `AddressInput`, `AddressDoc`, `AddressView`, `ADDRESS_LIMIT`, `listAddresses`, `getAddress`, `addAddress`, `plainText`; `GET`/`POST /api/account/addresses`; `INDIAN_STATES`.
- O2 (on `main`): `withTransaction(fn: (session: ClientSession) => Promise<T>)` (`src/server/db/transaction.ts`); `appendAudit(entry, { session })`.
- O6: placement answers 409 `address_not_found` when `addressId` is not in the caller's book, and an order stores an `AddressSnapshot`.
- O15: `AddressForm` in `src/components/checkout/address-form.tsx`, with the prototype's labels, autocomplete tokens and messages. P8 calls it as `AddressForm({ initial?: AddressView; submitLabel: string; onSubmit(input: AddressInputPayload): Promise<{ ok: true } | { ok: false; error: string }>; onCancel(): void })`, adding `initial` and `submitLabel` if O15 lacks them.
- O19: `src/app/(store)/account/orders/page.tsx` renders `OperateShell` (title "Your orders") around `OrderList` (`src/components/orders/order-list.tsx`, client, with its own signed-out panel and empty state); `ROUTES.orders = "/account/orders"`; the footer's "Track an order" links there. O18's `/order/[number]` is not under `/account` and P does not touch it.
- O17: deletes `"/checkout"` from `PENDING_ROUTES`.

**Interfaces relied on from Phase H** (the H plan's names):
- H6: `SignOutButton({ className?: string })` in `src/components/auth/sign-out-button.tsx`, and `signOut()` in `src/components/auth/api.ts`. On success it does a full `location.assign("/")`.
- H8: `GET /api/account/privacy/export` → 200 `application/json` with `Content-Disposition: attachment; filename="aarvion-data-<YYYY-MM-DD>.json"`; 401; 429 with `Retry-After`.
- H9: `POST /api/account/privacy/delete-request` → 201 `{ id, status: "open" }` or 200 with the open one; 429. `GET` → 200 `{ request: { id; status: "open" | "done" | "refused"; reason: "open_orders" | "staff_account" | "legal_hold" | "other" | null; createdAt; closedAt } | null }`.
- H4: refuses a production build while `PENDING_ROUTES` is non-empty. H3: `log` (`src/server/log.ts`), when merged.

**Interfaces relied on from Phase N:**
- N6's `verifiedDestination(user, channel)` reads `phone`/`phoneVerifiedAt` and `email`/`emailVerifiedAt` **at send time**. So a channel P links or changes is used from the next message on, and P writes nothing else for N.
- N's auth e2e step "the same account adds and verifies a phone" can switch from the seeding helper to P7's flow once P7 merges.
- N3/N4: `getDeps().sms.send({ to, templateId: "otp", vars: { code, minutes } })` and `getDeps().email.send({ to, subject, text, html })`.

**Interfaces relied on from Phase D:**
- D2's `AUDIT_ACTIONS` tuple gains P's four actions. If D2 has not merged, P1 extends the `AuditAction` union and D2 carries them over.
- D2's suspended `users.status` makes `getAuth` return null, so a suspended user gets 401 on every account route.

**Order and parallelism** (each arrow means "merged before"):
- **Wave 1, now, server only, beside O, N, D and H:**
  - **P1** (profile, consent, `withAccountUser`) → **P2** (address edit, delete, default);
  - **P3** (purpose-bound OTP) → **P4** (channels; also needs P1);
  - **P10** (the cart sentence) at any time.
- **Wave 2, UI:**
  - **P5** (shell and rail) needs H6 and O19;
  - P1 + P5 → **P6** (Profile, name; takes `/account` out of `PENDING_ROUTES`) → **P7** (channel rows; also needs P4);
  - P2 + P5 + O15 → **P8** (Addresses);
  - P1 + P5 + H8 + H9 → **P9** (Privacy).
- **Wave 3:** **P11** (e2e) after P6–P10. **P12** (finish review) last.
- Hotspots (merge serially, and merge `origin/main` before the last push): `src/config/routes.ts`, `routes.test.ts` and `e2e/helpers/pages.ts` (P5, P6, P8, P9; O17, O19); `src/server/audit.ts` (P1; D2, H8); `src/app/globals.css` (P5); `src/components/rx/rx-page.tsx` (P5; H6); `account-copy.ts` and `account.css` (P5–P9); CHANGELOG and `architecture.md` (all).

---

### Task P1: Profile and consent service, and the account route helper (PR `feat/account-profile-api`)

**Files:**
- Create: `src/server/account/respond.ts`, `src/server/account/profile.ts`, `src/server/account/profile.test.ts`, `src/app/api/account/profile/route.ts`, `src/app/api/account/consents/marketing/route.ts`, `tests/int/account-profile.test.ts`.
- Modify: `src/server/audit.ts` (+ the four `account.*` actions), `src/app/api/account/addresses/route.ts` (moved onto `withAccountUser` in its own `refactor` commit; `tests/int/addresses.test.ts` stays green unchanged), `docs/dev/architecture.md` (routes, rate-limit key note), `CHANGELOG.md`.

**Interfaces:**
- Consumes: `requireUser`, `sessionRefreshHeaders`, `AuthContext`; `hitRateLimit`; `assertSameOrigin`; `HttpError`, `jsonResponse`, `readJson`; `getUserById`; `PersonName`; `UserConsents`; `appendAudit`.
- Produces:
  - `ACCOUNT_LIMIT = { limit: 60, windowMs: 3_600_000 } as const`, key `account:user:<userIdHex>`.
  - `withAccountUser(req: Request, opts: { mutation: boolean; limited: boolean }, fn: (ctx: { auth: AuthContext; now: Date; headers: Headers }) => Promise<Response>): Promise<Response>`. Order: Origin when `mutation` → `requireUser` → `headers = sessionRefreshHeaders(auth)` → the shared limit when `limited` → `fn`. Errors are caught after the session is read: an `HttpError` becomes `{ error[, retryAfterSec] }` with its status, the headers and `Retry-After`; anything else is logged by error name and becomes 500 `internal_error` with the headers. `unstable_rethrow` comes first.
  - `type ProfileView = { name: string | null; phone: { value: string; verifiedAt: string } | null; email: { value: string; verifiedAt: string } | null; consents: { termsVersion: string; termsAt: string; adultAt: string; marketing: { optedIn: boolean; at: string } } | null }`. Dates are ISO strings. A channel shows only when its value **and** its `…VerifiedAt` are set.
  - `getProfile(userId: ObjectId): Promise<ProfileView | null>`.
  - `ProfilePatch = z.strictObject({ name: PersonName })`; `updateName(userId: ObjectId, name: string, now: Date): Promise<ProfileView>`, which audits `account.profile` with meta `{ field: "name" }`.
  - `MarketingBody = z.strictObject({ optedIn: z.boolean() })`; `setMarketingConsent(userId: ObjectId, optedIn: boolean, now: Date): Promise<{ ok: true; profile: ProfileView; changed: boolean } | { ok: false; error: "no_consent_record" }>`. It is one `updateOne` filtered by `{ _id, consents: { $type: "object" }, "consents.marketing.optedIn": { $ne: optedIn } }`. If nothing matches, a second read tells "unchanged" (ok, `changed: false`, no audit) apart from "no record" (409). It audits `account.marketing` with meta `{ optedIn }` only when changed.
  - `GET /api/account/profile` → 200 `{ profile }` | 401. `PATCH` (`ProfilePatch`) → 200 `{ profile }` | 400 | 401 | 403 | 429. `PUT /api/account/consents/marketing` (`MarketingBody`) → 200 `{ profile }` | 409 `no_consent_record` | 400 | 401 | 403 | 429.

- [ ] **Step 1: Write the failing tests.**
  - `profile.test.ts` (unit): `ProfilePatch` refuses `{ name: "A" }`, a name with U+202E, and an extra key `{ name: "Asha Rao", role: "admin" }`; it accepts `"  Asha Rao "` as `"Asha Rao"`. `MarketingBody` refuses `{ optedIn: "true" }`.
  - `tests/int/account-profile.test.ts`:
    - GET signed out → 401.
    - GET for an email-only user → `phone: null`, and `email.value` lowercase with `verifiedAt`.
    - A user with `phone` but no `phoneVerifiedAt` → `phone: null`.
    - The body has no `_id`, `role`, `addresses` or `createdAt`.
    - PATCH `"  Asha Rao "` → 200 with `name: "Asha Rao"`, and one `account.profile` audit row whose JSON does not contain "Asha".
    - PATCH with no Origin → 403.
    - The 61st account mutation in an hour (counting an address POST) → 429 with `Retry-After`, and `Set-Cookie` when the session slid.
    - Marketing `true` → `changed`, one audit row. `true` again → 200, `at` unchanged, still one audit row. A user without `consents` → 409.
    - A console spy sees no name.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/account && pnpm exec vitest run --project int tests/int/account-profile.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `respond.ts`, `profile.ts`, both routes and the audit actions. Then commit them.
- [ ] **Step 4: Run** the tests (expected: PASS), `pnpm exec vitest run --project unit src/server/route-config.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(account): add the profile and marketing consent routes`. Then move the address POST onto `withAccountUser` and commit `refactor(account): route the address book through withAccountUser`, with `tests/int/addresses.test.ts` green and unchanged.

### Task P2: Address edit, delete and default (PR `feat/address-edit-api`)

**Depends on:** P1.

**Files:**
- Create: `src/app/api/account/addresses/[id]/route.ts`, `src/app/api/account/addresses/[id]/default/route.ts`, `tests/int/address-edit.test.ts`.
- Modify: `src/server/account/addresses.ts` and `addresses.test.ts`, `docs/dev/architecture.md` (the `account/addresses.ts` row and the routes), `CHANGELOG.md`.

**Interfaces:**
- Consumes: O3's module; `withAccountUser`; `seedOrder` (`tests/helpers/orders.ts`).
- Produces:
  - `AddressId = z.string().regex(/^[0-9a-f]{24}$/)`. A mismatch answers 404 `not_found`.
  - `updateAddress(userId: ObjectId, id: string, input: AddressInput, now: Date): Promise<{ ok: true; address: AddressView } | { ok: false; error: "not_found" }>`.
  - `deleteAddress(userId: ObjectId, id: string, now: Date): Promise<{ ok: true } | { ok: false; error: "not_found" }>`.
  - `setDefaultAddress(userId: ObjectId, id: string, now: Date): Promise<{ ok: true } | { ok: false; error: "not_found" }>`.
  - Each is one `findOneAndUpdate` filtered by `{ _id: userId, "addresses.id": id }`, with a pipeline update and user text through `$literal`. Delete uses two `$set` stages: the first filters the id out; the second, when the remaining array is non-empty and none is default, sets `isDefault` on the element with the greatest `createdAt` (ties: the greater `id`).
  - `PUT /api/account/addresses/[id]` (`AddressInput`) → 200 `{ address, addresses }` | 404 | 400 | 401 | 403 | 429. `DELETE` → 200 `{ addresses }` | 404. `POST /api/account/addresses/[id]/default` → 200 `{ addresses }` | 404. All are limited by `ACCOUNT_LIMIT`.

- [ ] **Step 1: Write the failing tests** (`tests/int/address-edit.test.ts`; `addresses.test.ts` covers `AddressId`).
  - An edit keeps `id`, `createdAt` and `isDefault`. An edit with `makeDefault: true` on a non-default moves the default. `makeDefault: false` on the default keeps it the default.
  - Deleting the default of three → the newest remaining is the default. Deleting the last → `addresses: []`.
  - Set-default → exactly that one is default.
  - Another user's address id → 404, and their book is byte-identical after. `"abc"` and `"$where"` → 404.
  - A `line1` of `"$foo"` is stored as `"$foo"`.
  - No Origin → 403; signed out → 401.
  - **Review Focus 3:** 20 rounds on a 3-address book, each running in parallel `deleteAddress(A=default)`, `setDefaultAddress(B)` and `updateAddress(C, makeDefault: true)`. After each round, a non-empty book has exactly one default.
  - An order seeded with A's snapshot (`seedOrder`) keeps its `address` after A is deleted.
  - A console spy sees no address text.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/account && pnpm exec vitest run --project int tests/int/address-edit.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests (expected: PASS), `pnpm exec vitest run --project int tests/int/addresses.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(account): edit, delete and set a default address`.

  Split seam if over 400 lines: the default route and its tests in a second PR.

### Task P3: Purpose-bound OTP challenges and shared delivery (PR `refactor/otp-challenge-scope`, Opus)

**Files:**
- Create: `src/server/auth/deliver.ts`, `tests/int/otp-scope.test.ts`.
- Modify: `src/server/auth/otp.ts`, `src/server/auth/login.ts` (it calls `deliverOtp`; behaviour unchanged), `docs/dev/architecture.md` (the auth rows), `CHANGELOG.md`.

**Interfaces:**
- Consumes: `identifierKey`, `getDeps().sms` and `.email`, `OTP_TTL_MS`.
- Produces:
  - `type ChallengeScope = { kind: "login" } | { kind: "link"; userId: ObjectId }`; `LOGIN_SCOPE: ChallengeScope`; `challengeKey(id: Identifier, scope: ChallengeScope): string` (login: `identifierKey(id)`; link: `link:<userIdHex>:<identifierKey(id)>`).
  - `issueOtpChallenge(id, now, scope = LOGIN_SCOPE)`, `verifyOtpChallenge(id, code, now, scope = LOGIN_SCOPE)`, `checkOtpChallenge(id, code, now, scope = LOGIN_SCOPE)`, `resendCooldownSec(id, now, scope = LOGIN_SCOPE)`, `cancelOtpChallenge(id, challengeId, scope = LOGIN_SCOPE)`. The return types are unchanged, and the document `_id` is `challengeKey(id, scope)`.
  - `deliverOtp(id: Identifier, code: string, purpose: "login" | "link"): Promise<void>` (it throws on delivery failure). SMS always uses `templateId: "otp"` with `{ code, minutes: "5" }`. Login email copy is unchanged. Link email uses the subject and text in Business values, with the HTML form wrapping the code in `<strong>`.

- [ ] **Step 1: Write the failing tests** (`tests/int/otp-scope.test.ts`).
  - A link challenge for user A and identifier X. Verifying with `LOGIN_SCOPE` → `no_active_challenge`. Verifying with B's link scope → `no_active_challenge`. A's link scope with the right code → `ok`.
  - Issuing A's link challenge leaves X's login cooldown at 0, and the reverse.
  - `deliverOtp(X, "482913", "link")` with the mock email puts the link subject in the outbox; `"login"` keeps "Your Aarvion login code".
  - Every existing `tests/int/auth-otp-*.test.ts` and `src/server/auth/*.test.ts` passes unchanged.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/otp-scope.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in two commits: `refactor(auth): extract OTP delivery`, then `refactor(auth): scope OTP challenges by purpose`.
- [ ] **Step 4: Run** `pnpm exec vitest run --project int tests/int/otp-scope.test.ts tests/int/auth-otp-send.test.ts tests/int/auth-otp-verify.test.ts` (expected: PASS), then the full local check, including `e2e/login.spec.ts` and `e2e/auth.spec.ts`.
- [ ] **Step 5:** The commits are made. The PR title is `refactor(auth): scope OTP challenges by purpose`.

### Task P4: Link and change a channel (PR `feat/account-channels-api`, Opus)

**Depends on:** P1, P3.

**Files:**
- Create: `src/server/account/channels.ts`, `src/app/api/account/channels/send/route.ts`, `src/app/api/account/channels/verify/route.ts`, `tests/int/account-channels.test.ts`.
- Modify: `src/server/auth/sessions.ts` (+ `revokeOtherSessions`), `docs/dev/architecture.md` (routes, the rate-limit keys), `AGENTS.md` (Business invariants: "a channel is added or replaced only with a code sent to it; a change ends the account's other sessions"), `CHANGELOG.md`.

**Interfaces:**
- Consumes: P3's scoped OTP functions and `deliverOtp`; `normalizeIdentifier`; `OTP_SEND_LIMITS`, `OTP_VERIFY_IP_LIMIT`, `RESEND_AFTER_SEC`, `SendOtpBody` (`login.ts`); `hitRateLimit`, `peekRateLimit`; `withTransaction`, `appendAudit`; `getProfile`; `withAccountUser` (`limited: false`, since these routes have their own limits); `clientIp`, `ipBucket`.
- Produces:
  - `LINK_LIMITS = { sendPerUser: { limit: 5, windowMs: 3_600_000 }, failPerUser: { limit: 10, windowMs: 86_400_000 } } as const`.
  - `revokeOtherSessions(userId: ObjectId, keepSessionId: string): Promise<number>`.
  - `sendChannelCode(i: { user: UserDoc; channel: Channel; identifier: string; ipBucket: string; now: Date }): Promise<{ ok: true; resendAfterSec: 30 } | { ok: false; error: "invalid_identifier" | "unchanged" | "delivery_failed" } | { ok: false; error: "resend_cooldown" | "rate_limited"; retryAfterSec: number }>`. The order is fixed:
    1. normalise;
    2. `unchanged` when the value equals the user's own **verified** value for that channel (no code is sent);
    3. the link cooldown;
    4. `otp-send:ip:<bucket>`;
    5. `account:link-send:user:<id>`;
    6. `otp-send:id:<channel>:<value>`;
    7. issue (link scope);
    8. `deliverOtp(…, "link")`; a failure cancels the challenge and answers `delivery_failed`.

    Nothing reads another user before the code matches.
  - `verifyChannelCode(i: { auth: AuthContext; channel: Channel; identifier: string; code: string; ipBucket: string; now: Date }): Promise<{ ok: true; change: "added" | "changed"; profile: ProfileView } | { ok: false; error: "invalid_code" | "identifier_taken" } | { ok: false; error: "too_many_attempts" | "rate_limited"; retryAfterSec: number }>`. The order is fixed:
    1. normalise (`null` → `invalid_code`);
    2. `otp-verify:ip:<bucket>`;
    3. peek `account:link-fail:user:<id>`;
    4. `verifyOtpChallenge` (link scope); a mismatch hits the fail key; every failure → `invalid_code`;
    5. in one `withTransaction`: `findOneAndUpdate({ _id }, { $set: { [field]: value, [verifiedField]: now, updatedAt: now } }, { returnDocument: "before" })`, with the field from fixed channel tables, then `appendAudit` (`account.channel_add` when the field was absent, else `account.channel_change`; meta `{ channel }`). E11000 → `identifier_taken`;
    6. after commit, `revokeOtherSessions(user._id, auth.session._id)`;
    7. return `getProfile`.
  - `POST /api/account/channels/send` (`SendOtpBody`) → 200 `{ ok: true, resendAfterSec: 30 }` | 400 `invalid_identifier` | 409 `unchanged` | 429 `resend_cooldown` or `rate_limited` (`Retry-After`) | 503 `delivery_failed` | 401 | 403.
  - `POST /api/account/channels/verify` (`SendOtpBody.extend({ code: z.string().max(16) })`) → 200 `{ change, profile }` | 400 `invalid_code` | 409 `identifier_taken` | 429 `too_many_attempts` or `rate_limited` | 401 | 403.

- [ ] **Step 1: Write the failing tests** (`tests/int/account-channels.test.ts`; codes are read from the mock outbox with `tests/helpers/otp.ts`).
  - An email-only user adds a phone. Send → one SMS with `templateId: "otp"` to `+91…`. Verify → 200 `change: "added"`, and the profile shows the phone verified. An OTP login with that phone then gets the **same** user id.
  - A user changes their phone. A second session of the user → `GET /api/auth/me` 401. The current session → 200. A login with the old phone → `signup_required`.
  - **Review Focus 1:** user B owns phone P. A's send to P and A's send to a free phone Q return byte-identical JSON and status, and both put a code in the outbox. A's correct code for P → 409 `identifier_taken`, and A's and B's documents are unchanged. Users A and C each hold a code for the free email E and verify in parallel → exactly one 200 and one 409, and E is on exactly one user.
  - **Review Focus 2:** a code from `POST /api/auth/otp/send` for X, sent to `/channels/verify` → `invalid_code`. A link code for X, sent to `/api/auth/otp/verify` → `invalid_code`. C's session presenting A's link code → `invalid_code`. In each case, no field changes.
  - **Review Focus 5:** one audit row per success, with meta `{ channel: "phone" }`. The JSON of every audit row and every captured console line contains neither the number nor the email.
  - Sending to your own verified phone → 409 `unchanged`, and the outbox is empty. Sending to your phone stored without `phoneVerifiedAt` is allowed and verifies it.
  - Limits (clock helper past each cooldown): the 6th send in an hour to six numbers → 429. After 10 wrong codes, the right code → `too_many_attempts`.
  - Invariant after every case: `phoneVerifiedAt` or `emailVerifiedAt` is set.
  - No Origin → 403; signed out → 401.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/account-channels.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests (expected: PASS), `pnpm exec vitest run --project unit src/server/route-config.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(account): link and change a sign-in channel with an OTP`.

  Split seam if over 400 lines: the service and `revokeOtherSessions` with service-level tests in the first PR; the two routes and their HTTP tests in the second (`feat/account-channels-routes`).

### Task P5: Account shell, rail and sign-out placement (PR `feat/account-shell`)

**Depends on:** H6, O19.

**Files:**
- Create: `src/components/account/account-routes.ts`, `account-copy.ts`, `account-shell.tsx`, `account-shell.test.tsx`, `sign-in-panel.tsx`, `use-signed-out-watch.ts`, `use-signed-out-watch.test.tsx`, `account-isolation.test.ts`, `src/styles/account.css`.
- Modify:
  - `src/app/globals.css` (import `account.css`);
  - `src/app/(store)/account/prescriptions/page.tsx` and `src/app/(store)/account/orders/page.tsx` (`AccountShell` in place of `OperateShell`; the orders page adds a `.tab-head` with `h2` "Orders");
  - `src/components/rx/rx-page.tsx` and `rx-page.test.tsx` (drop H6's page-head `SignOutButton`; use the watch);
  - `src/config/routes.ts` and `routes.test.ts` (`PENDING_ROUTES` gains `"/account/addresses"` and `"/account/privacy"`);
  - `e2e/prescriptions.spec.ts` (if it asserts the band);
  - `docs/dev/architecture.md`, `docs/owner/copy-approvals.md` ("Phase P: account"), `CHANGELOG.md`.

**Interfaces:**
- Consumes: `OperateShell`; H6 `SignOutButton`; `fetchSessionState`; `openLogin`; `EmptyState` markup; O19's orders page and `OrderList`.
- Produces:
  - `ACCOUNT_ROUTES = { profile: "/account", addresses: "/account/addresses", prescriptions: "/account/prescriptions", orders: "/account/orders", privacy: "/account/privacy" } as const`; `type AccountSection = keyof typeof ACCOUNT_ROUTES`; `ACCOUNT_SECTIONS: readonly AccountSection[]` in that order. The test pins `prescriptions` equal to `ROUTES.uploadRx` and `orders` equal to `ROUTES.orders`.
  - `ACCOUNT_COPY` with `title`, `rail` ("Your account"), the five labels (Profile, Addresses, Prescriptions, Orders, Privacy), `signedOutTitle`, `signIn`, `loading`, `failed` and `retry`.
  - `AccountShell({ current: AccountSection; children: ReactNode })` (server): `OperateShell title={ACCOUNT_COPY.title}` → `div.acct-grid` → `div.acct-side` with `nav.tabs[aria-label="Your account"]` (`Link.tab` per section, `aria-current="page"` on `current`) and `<SignOutButton className="acct-signout" />` → `div.tab-panel` with `children`.
  - `SignInPanel({ next: string })` (client): the empty-state markup with a real `/login?next=<next>` link. A plain click calls `openLogin(next)`, and a modified click keeps the link.
  - `useSignedOutWatch(onSignedOut: () => void, enabled: boolean): void`: on `visibilitychange` to visible and on `focus`, with at most one request in flight, it calls `fetchSessionState()`. `out` calls `onSignedOut`; `in` and `unknown` do nothing.
  - `account.css`: `.acct-grid`, `.acct-side`, `.tabs`, `.tab`, `.tab .num` dropped, `.tab[aria-current="page"]` (the prototype's `[aria-selected="true"]` rules), `.tab-panel`, and the ≤ 960 px horizontal scroller, from `flows.css` 712–726 and 814–819.

- [ ] **Step 1: Write the failing tests.**
  - `account-shell.test.tsx`: five links in order with the five hrefs; exactly one `aria-current="page"`, on `current`; the `nav` is named "Your account"; one `main#main`; one button named "Sign out"; no element with `aria-live`.
  - `account-isolation.test.ts`: no non-test file outside `src/components/account/**` and `src/app/(store)/account/**` imports `@/components/account/` or `./account-`.
  - `use-signed-out-watch.test.tsx`: visible with `out` → called once; `unknown` → not called; two `focus` events in a row → one fetch.
  - `rx-page.test.tsx`: with two items rendered, a session that flips to `out` on `visibilitychange` → no patient name in the DOM, and the sign-in panel shows (**Review Focus 4**).
  - `routes.test.ts`: `PENDING_ROUTES` contains `/account`, `/account/addresses` and `/account/privacy`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/account src/components/rx && pnpm exec vitest run --project unit src/config src/styles src/components/account/account-isolation.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests (expected: PASS) and the full local check, including `e2e/links.spec.ts`, `e2e/auth.spec.ts` (H6's Sign out on `/account/prescriptions`, now in the rail) and `e2e/budgets.spec.ts` with the ratchets unchanged. **Visual** at 1440 and 390 against `account.html?state=account-prescriptions` and `?state=account-orders`.
- [ ] **Step 5: Commit** `feat(account): add the account shell and tab rail`.

### Task P6: Profile section: the page and the name (PR `feat/account-profile`)

**Depends on:** P1, P5.

**Files:**
- Create: `src/app/(store)/account/page.tsx`, `src/components/account/account-api.ts`, `account-api.test.ts`, `profile-loader.tsx`, `profile-page.tsx`, `profile-page.test.tsx`.
- Modify:
  - `account-copy.ts` and `account.css` (`.acct-form`, `.panel`, `.rows`, `.row`, `.row-label`, `.row-value`; `flows.css` 785 and the profile rows);
  - `src/config/routes.ts` and `routes.test.ts` (drop `"/account"`);
  - `e2e/helpers/pages.ts` (`START_PAGES` gains `/account`);
  - `docs/handoff.md` (deploy blocker 6: `/account` is built);
  - `docs/dev/architecture.md`, `docs/owner/copy-approvals.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: `call` (`src/components/auth/api.ts`); `TextField`, `Button`, `toast`; `formatMobile` (`src/components/auth/phone.ts`); P5's shell, panel and watch.
- Produces:
  - `account-api.ts` (no function throws; every result is `{ ok: true, … } | { ok: false; error: <route codes> | "unauthenticated" | "network"; retryAfterSec?: number }`): `getProfile(signal?)`, `saveName(name)`. P7–P9 add their functions to this module.
  - The page: static, `metadata = { title: "Your account", robots: { index: false } }`, `<AccountShell current="profile"><ProfileLoader /></AccountShell>`.
  - `ProfilePage` (lazy):
    - loading → `ACCOUNT_COPY.loading`; 401 → `SignInPanel next="/account"`; a failure → the note and "Try again";
    - loaded → `.tab-head` (`h2` "Profile", "Your name and how we reach you."), the name form ("Full name", `autocomplete="name"`, "Save changes"; empty → "Enter your full name."; server 400 → "Enter your full name, at least 2 letters."; success → `toast("Profile saved")` with focus kept on the button);
    - the "Sign-in and updates" panel with read-only rows: "Mobile" (`formatMobile`, "Verified") and "Email" ("Not added yet" when null), and the line "You can sign in with either one. Each changes only after we verify it with a code."
    - `useSignedOutWatch` drops the profile and shows the panel.

- [ ] **Step 1: Write the failing tests.**
  - `account-api.test.ts`: 401 → `unauthenticated`; a 429 body → `rate_limited` with `retryAfterSec`; a timeout → `network`.
  - `profile-page.test.tsx` (API mocked):
    - the name, `+91 98765 43210` with "Verified", and email "Not added yet";
    - an empty name → the field error, with no request sent;
    - a save calls `saveName("Asha Rao")`, and the toast text reaches `#live`;
    - a 401 → the sign-in panel;
    - the watch → the panel, with no phone left in the DOM;
    - `findClaims` is `[]`.
  - `routes.test.ts`: `/account` is not pending.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/account && pnpm exec vitest run --project unit src/config src/components/account/account-api.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests (expected: PASS) and the full local check, including `links.spec.ts` (the rail's `/account` link now answers 200) and `budgets.spec.ts`. **Visual** against `account.html?state=account-profile` at 1440 and 390.
- [ ] **Step 5: Commit** `feat(account): add the profile section`.

### Task P7: Profile section: add or change a phone or email (PR `feat/account-channels`)

**Depends on:** P4, P6.

**Files:**
- Create: `src/components/account/channel-row.tsx`, `channel-row.test.tsx`.
- Modify: `account-api.ts` and its test (+ `sendChannelCode`, `verifyChannelCode`), `profile-page.tsx`, `account-copy.ts`, `account.css` (`.row-more`, `.inline-otp`), `docs/owner/copy-approvals.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: `OtpField`, `OTP_LENGTH`; `LOGIN_COPY` (`incomplete`, `rateLimited`, `network`, `resendIn`, `resend`) and its wait-words helper; `normMobile`, `MOBILE_RE`, `EMAIL_RE` (`src/components/auth/phone.ts`); `announce`, `toast`.
- Produces: `ChannelRow({ kind: "mobile" | "email"; value: string | null; onChanged: (profile: ProfileView) => void })`, the prototype's `[data-channel]` row:
  - The button: "Change" (with sr-only " mobile number") or "Add mobile"; "Change" or "Add email". It has `aria-expanded` and `aria-controls`.
  - The identifier step: "New mobile number" with the `+91` prefix, `type="tel"` and `autocomplete="tel-national"`; or "Email address" with `type="email"` and `autocomplete="email"`. Then "Send code" and "Cancel".
  - The code step: "Code sent to <b class=mono>", the `OtpField` (`one-time-code`), "Verify", "Cancel", and "Send a new code" once 30 s have passed. On entering this step, it announces "We sent a 6-digit code to <value>." (prototype).
  - Errors on the field:
    - mismatch → "That code doesn’t match. Check it and try again.";
    - short code → `LOGIN_COPY.incomplete`;
    - `identifier_taken` → the "linked to another Aarvion account" sentence, shown on the identifier step;
    - `unchanged` → "That’s already your number." or "That’s already your email.";
    - 429 → `LOGIN_COPY.rateLimited(<wait words>)`;
    - network → `LOGIN_COPY.network`.
  - Success: a toast ("Mobile number changed and verified" or "Mobile number added and verified"; "Email added and verified" or "Email changed and verified", with " We signed you out on other devices." on a change), then the form collapses, focus goes to the row's button, and `onChanged`.
  - Cancel or Escape collapses the form and returns focus to the button.

- [ ] **Step 1: Write the failing tests** (`channel-row.test.tsx`, API mocked):
  - Add email: send, then verify → the toast "Email added and verified", the row shows the value with "Verified", and focus is on "Change".
  - A wrong code → the alert text, the `OtpField` in the `invalid` state, focus in the field.
  - `identifier_taken` → the message on the identifier step.
  - 429 with 120 s → "Too many codes requested. Try again in 2 minutes.".
  - Cancel → `aria-expanded="false"`, and focus on the button.
  - A phone change → the toast ends with the other-devices sentence.
  - One live region only.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/account/channel-row.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests (expected: PASS) and the full local check. **Visual** of the open row at 1440 and 390 against the prototype's inline OTP.
- [ ] **Step 5: Commit** `feat(account): add or change the phone and email with a code`.

### Task P8: Addresses section (PR `feat/account-addresses`)

**Depends on:** P2, P5, O15.

**Files:**
- Create: `src/app/(store)/account/addresses/page.tsx`, `src/components/account/addresses-loader.tsx`, `addresses-page.tsx`, `addresses-page.test.tsx`.
- Modify:
  - `account-api.ts` and its test (+ `listAddresses`, `addAddress`, `updateAddress`, `deleteAddress`, `setDefaultAddress`, over the O3 and P2 routes);
  - `src/components/checkout/address-form.tsx` (only if `initial`/`submitLabel` are missing);
  - `account-copy.ts`, `account.css` (`.cards`, `.card`, `.card-title`, `.card-actions`; `flows.css` 737–742 and 834);
  - `src/config/routes.ts` and the test (drop `"/account/addresses"`); `e2e/helpers/pages.ts`;
  - `docs/dev/architecture.md`, `docs/owner/copy-approvals.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: O15 `AddressForm`; `AddressView` (type only); `toast` with `{ action: "Undo", onAction }`; P5's shell, panel and watch.
- Produces:
  - The page (`title: "Addresses"`, noindex, `current="addresses"`).
  - `AddressesPage` (lazy):
    - `.tab-head`: `h2` "Addresses"; "Add address" (`aria-expanded`, `aria-controls`, disabled at 10); and "<n> of 10 saved. The default is picked first at checkout." (prototype).
    - The form, titled "New address" or "Edit address" (`h3[tabindex=-1]`, focused on open), with "Save address" and "Cancel".
    - `ul.cards` of `li.card` (`.is-default`): the name with a "Default" tag, an `<address>` with the lines, and the mobile. The actions are "Edit", "Set as default" and "Remove", with the prototype's sr-only suffixes. There is no Remove on the default unless it is the only card.
    - The toasts:
      - "Address saved" and "Address updated" (focus to that card's Edit);
      - "<name>’s address is now the default" (focus to its Edit);
      - "Address removed" with "Undo" (focus to "Add address"). Undo calls `addAddress` with the removed fields and `makeDefault` equal to its old flag.
    - An empty book shows "No saved addresses yet".
    - A 404 on edit, delete or default reloads the list and says "This address was already removed."
    - A 409 `address_limit` on Undo says "Your address book is full, so the address couldn’t be put back."

- [ ] **Step 1: Write the failing tests** (`addresses-page.test.tsx`, API mocked):
  - The default is listed first, with its tag.
  - Edit pre-fills, calls `updateAddress`, toasts "Address updated" and returns focus.
  - Set as default → the toast and the focus.
  - Remove → the toast with Undo; Undo → `addAddress` with the same fields.
  - A 404 on edit → the sentence and a reload (**Review Focus 3**).
  - 10 cards → "Add address" is disabled.
  - Two cards → no Remove on the default.
  - The watch → the panel, with no address text left in the DOM.
  - `findClaims` is `[]`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/account/addresses-page.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests (expected: PASS) and the full local check, including `e2e/checkout` (if O20 has merged) and `budgets.spec.ts`. **Visual** against `account.html?state=account-addresses`.
- [ ] **Step 5: Commit** `feat(account): add the addresses section`.

  Split seam if over 400 lines: Remove and Undo in a second PR.

### Task P9: Privacy section: consents, marketing, export and deletion (PR `feat/account-privacy`)

**Depends on:** P1, P5, H8, H9.

**Files:**
- Create: `src/app/(store)/account/privacy/page.tsx`, `src/components/account/privacy-loader.tsx`, `privacy-page.tsx`, `delete-dialog.tsx`, `privacy-page.test.tsx`.
- Modify:
  - `account-api.ts` and its test (+ `setMarketing`, `downloadExport`, `getDeletionRequest`, `requestDeletion`);
  - `account-copy.ts`, `account.css` (`.privacy`, `.box`, `.switch-row`, `.switch`; `flows.css` 255–260 and 764–767);
  - `src/config/routes.ts` and the test (drop `"/account/privacy"`); `e2e/helpers/pages.ts`;
  - `docs/handoff.md` (deploy blocker 6: account done);
  - `docs/dev/architecture.md`, `docs/owner/copy-approvals.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: H8 and H9 routes; `Overlay` (dialog, `returnFocusTo`); `formatIstDay`/`istDayOf` (`rx-page-copy.ts`); `toast`.
- Produces:
  - `downloadExport(): Promise<{ ok: true; blob: Blob; filename: string } | { ok: false; error: "rate_limited" | "unauthenticated" | "network"; retryAfterSec?: number }>`. The filename comes from `Content-Disposition`, with `aarvion-data.json` as the fallback.
  - The page (`title: "Privacy"`, noindex, `current="privacy"`).
  - `PrivacyPage` (lazy):
    - `.tab-head` ("Privacy", "Your data and the messages you get from us.").
    - Box "Messages from Aarvion": `button.switch[role=switch][aria-checked]`, labelled by "Tell me about new Aarvion medicines by SMS and email", with the prototype's small print and toasts. Without consents it shows "Not recorded" and no switch.
    - Box "What you agreed to": the Terms line and the 18+ line.
    - Box "Download your data": the prototype's paragraph and "Download a copy" (busy "Preparing your file…"). On success it saves through `URL.createObjectURL` and an `a[download]` click, then revokes the URL. 429 → the 5-a-day sentence with the wait.
    - Box "Delete your account": the prototype's paragraph and "Request deletion" (`btn-danger-quiet`, `aria-haspopup="dialog"`). It opens `DeleteDialog` ("Delete your account?", the body, "Request deletion", "Keep my account"). On confirm: POST, close, focus returns to the status line (`[tabindex=-1]`), and the status shows.
    - The status from `GET`: open → "Deletion requested on <d MMM yyyy>. …"; refused `open_orders` → its sentence; refused otherwise → "…Contact us for help."; none → the button.

- [ ] **Step 1: Write the failing tests** (`privacy-page.test.tsx`, API mocked):
  - The switch has `role="switch"` and `aria-checked` from the profile. A click calls `setMarketing(true)`, and the toast "You’ll hear about new Aarvion medicines" follows.
  - No consents → "Not recorded", with no switch.
  - Export success → `createObjectURL` gets the blob, and an anchor with `download="aarvion-data-2026-11-30.json"` is clicked. 429 with 3600 → "…Try again in 1 hour.".
  - The dialog: Keep → closed, no POST, focus back on the button. Confirm → POST, the open status with the date, focus on the status.
  - Refused `open_orders` → its sentence.
  - The watch → the panel.
  - `findClaims` is `[]`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/account/privacy-page.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests (expected: PASS) and the full local check, including `links.spec.ts` and `budgets.spec.ts`. With O17 merged, `PENDING_ROUTES` is now `[]`. Run H4's gate locally: `VERCEL_ENV=production pnpm exec tsx scripts/vercel-build-gate.ts` must not list `PENDING_ROUTES` (other keys may fail without production env). **Visual** against `account.html?state=account-privacy`, and the dialog at 390 (a bottom sheet).
- [ ] **Step 5: Commit** `feat(account): add the privacy section`.

  Split seam if over 400 lines: the deletion dialog and status in a second PR.

### Task P10: Say so when a cart call finds the shopper signed out (PR `fix/cart-signed-out-sentence`)

**Files:**
- Modify: `src/lib/cart/store.ts` (`CartIssue` gains `{ kind: "signed_out" }`), `src/lib/cart/user-mode.ts` (emit it when a 401 drops a **user-mode** cart to guest, in `settle` and in `signIn`), `src/components/cart/cart-sync.tsx` (`COPY.signedOut` and the `sentence()` case), `src/lib/cart/store.test.ts`, the cart-sync test, `docs/owner/copy-approvals.md` (replace the "Still to write" item with the sentence), `docs/decisions/rulings.md` (mark KR8 M7 as accepted, pointing to this plan), `CHANGELOG.md`.

**Interfaces:**
- Consumes: `cartStore.onIssue`, `announce` (through CartSync's `say`).
- Produces: issue kind `signed_out`, emitted at most once per drop; and `COPY.signedOut = "You’ve been signed out. Sign in again to see your cart."` in the lazy CartSync chunk, not in `cart-sentences.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `store.test.ts`: a 401 on `addItem` in user mode → one `signed_out` issue, and the store is guest and empty. A 401 while already guest → no issue. Two queued requests both answering 401 → one issue.
  - The cart-sync test: the issue → the sentence reaches `#live`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/lib/cart && pnpm exec vitest run --project ui src/components/cart`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests (expected: PASS) and the full local check. `budgets.spec.ts` must pass with the ratchets unchanged. If it does not, move the emit into CartSync's existing 401 path, record the move in the PR, and keep the ratchets.
- [ ] **Step 5: Commit** `fix(cart): tell a shopper who was signed out why the cart emptied`.

### Task P11: Account end-to-end tests (PR `test/e2e-account`)

**Depends on:** P6–P10.

**Files:**
- Create: `e2e/account.spec.ts`.
- Modify: `docs/dev/testing.md`, `CHANGELOG.md`.

- [ ] **Step 1: Write the specs** (dev outbox codes; seeded e2e database):
  1. Sign in by email, then `/account`: change the name, reload, and see it. Add a phone with the outbox code → "Verified". Sign out from the rail → `/`. Sign in with the phone → the same name on `/account`.
  2. `/account/addresses`: add two (the second as default), edit the first, set it as default, remove the other, press Undo → two cards, with exactly one "Default".
  3. `/account/privacy`: turn marketing on and reload → still on. Download → a `download` event whose suggested filename matches `^aarvion-data-\d{4}-\d{2}-\d{2}\.json$`, and the JSON has `format: "aarvion-export-v1"`. Request deletion and confirm → the open status.
  4. **Review Focus 4:** two pages in one context. Page A is on `/account/prescriptions` with one uploaded Rx ("Asha Rao"). Page B presses Sign out. `page.bringToFront()` on A → no "Asha Rao", and the sign-in panel shows.
  5. Every rail link from `/account` loads with `aria-current="page"` on its own entry; Back returns to the previous section.
- [ ] **Step 2: Run** `pnpm test:e2e e2e/account.spec.ts` on the seeded e2e database. Expected: PASS. These pin behaviour built in P5–P10, so a failure is a bug to fix in this PR, test first.
- [ ] **Step 3: Commit** `test(e2e): cover the account sections end to end`.

### Task P12: Phase P finish-review gate (PR `fix/p-finish-review`)

- [ ] **Step 1:** A fresh reviewer (the most capable model) reads `<P1 base>..main` against this plan and `docs/requirements.md` §5.2, §5.3 and §10, using Review Focus 1–5 as the checklist. They check every `/api/account/**` handler for `withAccountUser`, `await connection()` on GETs, ownership in every filter, the limits, and that no name, phone, email or address appears in a log, an audit `meta` or an error body. They also confirm that `src/components/account/**` is absent from the `/` and `/product/sacuwin-100` first-load chunk lists (`budgets.spec.ts` output).
- [ ] **Step 2: VISUAL** at 1440 and 390 for every section and every open state (inline OTP, address form, the deletion dialog) against `account.html`, including reduced motion and keyboard-only use of the rail.
- [ ] **Step 3:** Fix the findings, test first, in PRs of at most 400 lines. Persist the ledger to `docs/decisions/phase-p-ledger.md` (with local paths and agent ids redacted), and copy the execution rulings into `docs/decisions/rulings.md` ("Phase P execution rulings"). Update `docs/handoff.md`: P is done, and deploy blocker 6 is cleared once O17 has merged.

## After this plan

- **H:** H4's `PENDING_ROUTES` key passes once P9 and O17 merge. H13's axe and 360 px checks gain the three new start pages automatically (`START_PAGES`). H17 no longer waits on P.
- **N:** the auth e2e step "the same account adds and verifies a phone" uses P7's flow instead of the seeding helper. If the owner later wants a per-channel preference, it is a new field read by `resolveDestination`, with a switch row in P9's Privacy box.
- **O:** none; P only wraps `/account/orders`.
- **D:** P's four audit actions join `AUDIT_ACTIONS`, and the audit-trail UI labels them.
- **Owner:** PG1 (copy) and PG2 (the rulings above).
