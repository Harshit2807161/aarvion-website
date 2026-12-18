# Performance: first-load JavaScript

What ships to a visitor on the first request of a store page, why, and how to keep it small. The two
ratchets (`HOME_JS_BUDGET_BYTES`, `PRODUCT_JS_BUDGET_BYTES` in `e2e/budgets.spec.ts`) can only go
down; this page is the audit behind them (task H15, 2026-12-16) and the method to repeat it.

## How the number is measured

`scriptBytes` (`e2e/helpers/perf.ts`) sums `encodedBodySize` (the gzipped transfer size) of every
script the page requested by the `load` event. The test warms the server first, in a fresh browser
context, so the measured visit is warm. CI reads about 230 B above a local build (233 B on `/` and 230 B on the product page in #465), hence the 600 B
headroom on each ratchet. Each run prints `first-load JS <path>: <bytes> B ... headroom <n> B` (and
adds it as a test annotation), so the log holds the number to ratchet from.

To audit: `pnpm build`, then `pnpm exec next experimental-analyze -o` (writes
`.next/diagnostics/analyze` without a server), then
`pnpm exec next experimental-analyze export --route '/product/[slug]'` for JSON Lines (a `part`
record per module per output chunk, with `size` and `compressed_size`). The analyzer's chunk file
names differ from the build's, so match chunks by raw size. Its `compressed_size` is a per-module
estimate (it sums to more than the real gzip of a chunk); trust the build's real bytes for budgets
and the estimate only to rank modules.

## Result

| Page | Before (main, local) | After (local) | CI before | Ratchet before | Ratchet after |
| --- | --- | --- | --- | --- | --- |
| `/` | 174,115 B | 165,235 B | 174,159 B (D14 C1) | 174,400 B | 165,835 B |
| `/product/sacuwin-100` | 169,857 B | 160,978 B | 169,912 B (O18 A) | 170,150 B | 161,578 B |

CI after (PR #465, e2e job): `/` 165,468 B (headroom 367 B), `/product/sacuwin-100` 161,208 B (headroom 370 B), 233 B and 230 B above local. Three consecutive local
runs of the budget spec gave the same bytes each time (gzip is deterministic for a build).

One trim did all of it: **`tailwind-merge` left the first-load path, -8,880 B on `/` and -8,879 B on the product page**
(`src/lib/cx.ts`, commit `perf(store): keep tailwind-merge off the first-load path`).

## First-load chunks, `/product/sacuwin-100` after the trim (gzip, real)

| Chunk | Bytes | Owner |
| --- | --- | --- |
| `18_6lf9ig745r` | 73,282 | framework: React DOM client |
| `0bi7rbp0kzo2y` | 46,592 | Next client (router, segment cache, flight client) |
| `1ktoe7xvucc3t` | 11,146 | shared chrome: header search island, cart store, account pill, cart pill, announce bar, `CartSyncLoader`, `next/link` |
| `1d00-ufe0xtl8` | 7,759 | framework: React, Next navigation and error boundaries |
| `0dv4bmffada1_` | 6,218 | page: `next/image` client code and `CartControl` (on `/` this slot is the 10,475 B banner, carousel, film and rail chunk) |
| `0nvm1fm1ppts0` | 5,879 | Next layout router, `Icon` set, toaster and live region |
| `1n2lju2kqx_de` | 4,496 | the root `error.tsx` (see below) |
| `turbopack-2u1d16houkiyo` | 3,909 | Turbopack runtime |
| three tiny chunks | 1,697 | `global-error`, the head manager context, a runtime stub |
| **Total** | **160,978** | |

No admin or account code is in any first-load chunk of either page (checked by searching the
chunks the two HTML files reference for `/api/admin`, `/api/account`, the staff queue and the viewer;
`src/components/admin/boundary.test.ts` guards the imports).

## Candidates, with verdicts

| Candidate | Cost in first load | Verdict |
| --- | --- | --- |
| `tailwind-merge` (via `cn`) | 8,741 B estimated, 8,880 B real | **Removed.** Every call passed the project's own class names, never two Tailwind utilities, so the merge returned its input. `cx` (clsx alone) replaces `cn` in the store components. `cn` stays for `ui/input-otp.tsx` (it passes `has-disabled:opacity-50`), which is lazy; `src/lib/cx.test.ts` fails if any other file imports `cn` or `tailwind-merge`. |
| Legacy polyfills (`browserslist`) | 0 B | None. The 112 kB (39 kB gzip) `polyfill-nomodule` chunk is `<script noModule>`, so modern browsers never request it; it is not in either measurement. No `browserslist` is set; Next's defaults apply. Left as is. |
| `partialPrefetching`'s client cost | 0 B | None. A build with it off read the same 165,235 B and 160,978 B. The segment cache it uses is part of Next's client chunk either way. Left on. |
| Radix dialog | 0 B | Not in first load: it is in the lazy `CartDrawer` chunk (about 7 kB gzip estimated with focus scope and the dismissable layer), fetched on the first cart-pill click. |
| `input-otp` | 0 B | Not in first load: only in the login chunks (`LoginFlow`, 3.7 kB estimated). |
| Duplicated helpers across chunks | about 1.3 kB real, not taken | `next/link`, `shared/lib/utils` and `format-url` are in both the header chunk and the root `error.tsx` chunk (Turbopack copies a module into each chunk group that needs it). Fixing it would mean moving `error.tsx`'s body off the first load, which the ruling in the next row rules out. |
| Root `error.tsx` | 4,496 B real | **Kept eager, by ruling (coordinator, H15 review, 2026-12-16; `docs/decisions/rulings.md`).** The error page must work when the network is down, and a lazy body needs a fetch exactly then. Cost accepted: about 4.5 kB of first load on every store page. |
| `CartSyncLoader` | about 0.4 kB estimated | Already a thin loader; the cart store it starts (`src/lib/cart/store.ts`, about 1.1 kB) is needed by the header's cart pill. |
| Header search island | about 2.8 kB estimated (`header-search`, `use-product-search`, `use-combobox`) | Already lazy for the listbox (#245). Never swap the focused input (K6 ruling). |
| Scroll film (`film/engine.ts`, `progress.ts`) on `/` | about 1.6 kB estimated | Not taken. Importing it lazily at mount still downloads it before `load`, so the measured bytes would not drop, and a deferred start would show the pinned stages unmoved. |

## Rules for the next change

- A store page's first load only goes down. Never raise a ratchet; lower it (to the measured warm
  bytes plus 600 B) when a change shrinks it, and say so in the CHANGELOG.
- Class names that are the project's own (`btn`, `is-current`) use `cx`. Use `cn` only where two
  Tailwind utilities can meet, and not in code reachable from the shell, header, home or product page.
- Admin and account code stays out of store chunks: `src/components/admin/boundary.test.ts` guards the admin imports, `src/components/account/account-isolation.test.ts` the account ones, and the two first-load tests in `e2e/budgets.spec.ts` check the shipped chunks for account text.
