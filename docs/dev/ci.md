# CI, PR guards and the merge gate

## Workflows

**`.github/workflows/ci.yml`** runs on every pull request and on pushes to `main`. A newer push
to the same PR cancels the older run; runs on `main` are never cancelled. Permissions:
`contents: read`. Every job checks out, installs pnpm (`pnpm/action-setup@v6`) and Node from
`.nvmrc` (`actions/setup-node@v7`, pnpm cache), then `pnpm install --frozen-lockfile`.
Every job has a `timeout-minutes` (about 10× its usual run): `lint`, `typecheck` and `unit` 10,
`int` and `build` 15, `e2e` 20, so a hung job fails instead of running until GitHub's 6 h cap.

| Job id | Runs | Notes |
| --- | --- | --- |
| `lint` | `pnpm lint` | |
| `typecheck` | `pnpm typecheck` | |
| `unit` | `pnpm test:unit` | the `unit` and `ui` Vitest projects |
| `int` | `pnpm test:int` | caches the mongod binary in `MONGOMS_DOWNLOAD_DIR` (`actions/cache@v6`, keyed on the lockfile) |
| `build` | `pnpm db:up`, `pnpm db:indexes`, `pnpm seed`, `pnpm build`, `pnpm check:rx-trace` (all five rx routes ship pdf-lib, sharp and the PDF worker) | `MONGODB_DB=aarvion_build`: pages prerender from the catalogue (Cache Components) |
| `e2e` | `playwright install --with-deps chromium`, `pnpm db:up`, `pnpm db:indexes`, `pnpm seed`, `pnpm test:e2e` | `MONGODB_DB=aarvion_e2e`, `CI=true`; uploads the `playwright-report` artifact on failure (7 days) |

**`.github/workflows/pr-guards.yml`** runs when a PR is opened, edited, synchronised or
reopened.

| Job id | Checks |
| --- | --- |
| `pr-title` | Conventional Commit title (`amannn/action-semantic-pull-request@v6`); types `feat fix refactor test docs chore perf ci build` |
| `branch-name` | `^(feat\|fix\|chore\|ci\|test\|docs\|refactor\|perf\|build)/[a-z0-9-]+$`; `dependabot/**` allowed |
| `pr-size` | `scripts/pr-size.ts` against `origin/<base>`; fails over 800 changed lines |

**Lighthouse (`lighthouse-preview.yml` then `lighthouse.yml`, H14)** runs Lighthouse (mobile preset,
3 runs, median) on six URLs of each successful Vercel Preview. It is **not a required check yet**
and is **inert until the owner sets up Vercel** (gates below).

| Workflow | Trigger | Holds | Does |
| --- | --- | --- | --- |
| `lighthouse-preview.yml` (job `record`) | `deployment_status`, state `success`, environment starts with `Preview` | no secret, no permission | writes the Preview's `target_url` to `preview.json` and uploads it (1 day) |
| `lighthouse.yml` (job `lighthouse`) | `workflow_run` of "Lighthouse preview", successful, started by `deployment_status` | `LHCI_BYPASS_SECRET`; `contents: read`, `actions: read`, `statuses: write` | checks out the default branch, validates the recorded URL, runs `lhci collect` and `lhci assert`, posts a commit status `lighthouse` on the deployed commit |

**Why two workflows (rulings R18 and the follow-up).** For `deployment_status`, GitHub runs the
workflow file **of the deployed commit**, so a pull request can edit it, and anything that file
does may read every secret the repository gives that event. The first workflow therefore holds
nothing, and its output is untrusted. `workflow_run` always runs the workflow file from the
**default branch**, so the second one cannot be changed by a pull request. It:
- checks out the default branch (never the deployed commit) with no persisted credentials, and
  uses no dependency cache, so nothing a deployed branch wrote is restored;
- validates the recorded URL with `scripts/lighthouse-target.ts` before any secret is used: it must
  be `https://<host>` with no port, path, query or credentials, `<host>` must end in `.vercel.app`
  and fully match the repository variable `LIGHTHOUSE_PREVIEW_HOST_REGEX` (for example
  `aarvion-website-[a-z0-9-]+-<team-slug>\.vercel\.app`). Without the variable the job fails with a
  message naming gate G3;
- gives `LHCI_BYPASS_SECRET` to the collect step only, as an env var, masked and never echoed;
- pins every action by commit SHA (it is the one workflow that holds a deployment secret; update
  the SHA and the `# vN` comment together);
- uploads no report: the header is stored in a Lighthouse report's `configSettings`, and artifacts
  on a public repo are downloadable by anyone.

**How the bypass works.** The secret is never `extraHeaders` (that goes to every request, third
parties included) and never a query parameter. `scripts/lighthouse-bypass.cjs` (lhci's
`puppeteerScript`) turns request interception on, sends `x-vercel-protection-bypass` and
`x-vercel-set-bypass-cookie: true` on exactly one request, the first navigation to the Preview's
`/robots.txt` (plain text, so no pull-request script runs while the secret is in play), and aborts
every request to another host. Vercel answers with `_vercel_jwt`, a cookie for that host only, and
Lighthouse then runs carrying only the cookie. `lighthouserc.json` also blocks the CSP's
third-party hosts and the Vercel toolbar (`checkout.razorpay.com`, `api.razorpay.com`,
`vercel.com`, `vercel.live`).

**What it does not protect.** The secret only unlocks Previews of this project, not production or
any account. The Preview's own server sees the headers of that one request, so a pull request's
server code can capture the secret, and its page code can read the cookie. That is accepted; hence
a **dedicated** secret that is not exposed to deployments (owner steps below) and rotation.
Residual risk (a pull request's own `.github/workflows/*.yml` runs on its deployment event with
whatever secrets GitHub gives that event) is why the fork rule below exists.

**Budgets** (`lighthouserc.json`, per URL, median of 3): performance 0.90, accessibility 0.95,
best practices 0.90, LCP 2500 ms, CLS 0.1, TBT 200 ms are errors. **SEO 0.90 is only a warning on
a Preview**, because every non-production page is `noindex` (local score 0.66). When H17 adds a
run against production, use `lighthouserc.production.json` (`lhci assert --config=...`): SEO is an
error on the four indexable URLs and not asserted on `/login` and `/cart`, which are `noindex` by
design. The strict accessibility gate is axe with zero violations (`e2e/a11y.spec.ts`, in the
required `e2e` job).

**Owner steps (gates G3, G4, G12).** None of this runs until they are done.
1. G3: Vercel Pro team linked to the repo, Deployment Protection on for Previews, and **Git Fork
   Protection left on**. **Never authorize a fork's deployment without reading its `.github/`
   diff**: an authorized fork deployment runs that fork's workflow files with this repository's
   event secrets.
2. G3: in the project's "Protection Bypass for Automation" create a **separate** secret for
   Lighthouse (note "Lighthouse CI") and make sure it is **not** the one exposed to deployments
   as `VERCEL_AUTOMATION_BYPASS_SECRET` (Vercel exposes one secret per project to every deployment's
   code). Add it as the Actions secret `LHCI_BYPASS_SECRET`. Confirm that the bypass
   redirect strips the secret and that Lighthouse keeps the cookie (not testable before G3).
3. G3: set the repository variable `LIGHTHOUSE_PREVIEW_HOST_REGEX` to the project's Preview host
   pattern (Settings, Secrets and variables, Actions, Variables).
4. G4: the Preview database is seeded and indexed.
5. G12: add `lighthouse` to branch protection's required checks (it is a commit status written by
   the job) and to `scripts/merge-gate.sh` in the same change.
6. Rotate `LHCI_BYPASS_SECRET` periodically (Vercel, then the Actions secret), and at once if a
   Preview ran code you did not trust.

To debug a failure, run Lighthouse locally against a build (no secret needed, the script does
nothing without `LHCI_BYPASS_SECRET`):

```sh
pnpm build && pnpm start        # with the e2e environment, on a free PORT
pnpm exec lhci collect --url=http://localhost:3000/ --numberOfRuns=3 \
  --chromePath="$CHROME_PATH"   # then: pnpm exec lhci assert
```

`scripts/lighthouserc.test.ts` guards the budgets, the URLs, the SEO ruling, the permissions and
the no-upload and no-secret-leak rules of both workflows.

## pr-size

`pnpm pr-size origin/main` sums added and deleted lines from `git diff --numstat
origin/main...HEAD`, skipping:

- `pnpm-lock.yaml`, `data/**`, `docs/superpowers/**`, `docs/decisions/**`, `public/**` (since #48),
  `assets/fonts/*.txt` (font licences, since #57);
- `**/*.webp`, `**/*.png`, `**/*.svg` and binary rows;
- files whose first line contains `@generated shadcn`.

Everything else counts, including `docs/dev/**`, `docs/plan/**`, `AGENTS.md`, `CHANGELOG.md`,
`scripts/merge-gate.sh` and tests. Because `public/**` is excluded, keep code out of `public/`:
it would not be counted. **Every PR must pass it, docs included** (owner, 2026-11-18, when the
1,740-line docs PR #47 was split; recorded in `docs/decisions/rulings.md`).
Earlier phases treated it as advisory and let a few PRs land over 400 by ruling
(`docs/decisions/phase-ca-ledger.md`); that no longer applies. A PR over 800 is split along
commit or file seams into PRs cut fresh from `origin/main` (with cherry-picks or
`git checkout <branch> -- <paths>`). Tests are never dropped to fit, and the guard is never
changed to pass.

## The merge gate

GitHub branch protection **is applied** on `main` (since 2026-11-19, when the repo went public):
the nine checks below are required by name, history must be linear, and force pushes and branch
deletion are blocked. Settings and payload: [docs/decisions/repo.md](../decisions/repo.md).
`scripts/merge-gate.sh` still verifies the checks by name before merging.

1. Wait for the checks: `gh pr checks <n> --watch --interval 20`. A brand-new PR may report "no
   checks" for a few seconds.
2. Read `gh pr checks <n>` and confirm **each of these nine by name shows `pass`**: `lint`,
   `typecheck`, `unit`, `int`, `build`, `e2e`, `pr-title`, `branch-name`, `pr-size`. A missing
   check (a workflow that never triggered) or a pending one blocks. "Everything shown is green"
   is not enough.
3. Merge with `gh pr merge <n> --squash`. Never pass `--delete-branch`; the owner is asked
   before any remote branch is deleted.
4. Only the authorised controller merges (see [AGENTS.md](../../AGENTS.md#branches-commits-and-prs)).
   Otherwise, ask a human.

The squash commit on `main` is the PR title plus `(#n)`; its body is the branch's commit messages
unless a body file is passed.

**`scripts/merge-gate.sh <pr-number> [body-file]`** runs steps 1–3 (it needs an authenticated
`gh`):
- it waits for the checks to register and finish, then requires all nine checks above to show
  `pass` by name, and stops with `BLOCKED: required check '<name>' not passing` otherwise;
- `ALLOW_OVERSIZE=1 scripts/merge-gate.sh <n>` drops `pr-size` from the list. Use it only for an
  exception with a ruling already recorded in `docs/decisions/rulings.md` (for example a design
  prototype import), and cite the ruling in the PR;
- it merges with `gh pr merge --squash` only: it never deletes branches and never force-merges
  (no `--admin`, no bypass of a failing check).

## Dependabot

`.github/dependabot.yml`:
- npm, weekly, commit prefix `chore(deps)`; semver-major `@types/node` bumps are ignored because
  the runtime is Node 24 (#9 was closed for that reason);
- GitHub Actions, monthly, commit prefix `ci(deps)`.

The prefixes make Dependabot titles pass `pr-title`, and its `dependabot/**` branches pass
`branch-name`. Merge a bump through the same gate when it is green; group bumps into one
CHANGELOG line per release. If two bumps conflict, comment `@dependabot rebase` on the stale one:
Dependabot then rewrites its own branch, which is allowed because no person's work is on it. We
never force-push. Closing the PR and letting Dependabot reopen it works too.

## Known gaps

- The UI plan's Global Constraints list "docs" as excluded from the size count; the script does
  not exclude them, and the owner keeps it that way, so docs PRs split like code PRs.
