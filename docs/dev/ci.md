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

**`.github/workflows/lighthouse.yml`** (H14) runs on `deployment_status` when a Vercel Preview
deployment succeeds (`state == 'success'` and an environment that starts with `Preview`). Job id
`lighthouse`. It is **not a required check yet** and is **inert until the owner sets up Vercel**:
no Preview exists before gates G3 (Vercel Pro team, Deployment Protection on, and the
`VERCEL_AUTOMATION_BYPASS_SECRET` Actions secret) and G4 (the Preview database). G12 (a repo
setting only the owner can change) adds `lighthouse` to branch protection's required checks, and
`scripts/merge-gate.sh`'s list gains it in the same change.

What it does: checks out the **default branch**, installs the pinned `@lhci/cli`, runs
`lhci collect` (3 runs, mobile preset) on the six URLs in `lighthouserc.json` against the
deployment's `target_url`, then `lhci assert` against the budgets in the same file: performance
0.90, accessibility 0.95, best practices 0.90, SEO 0.90, LCP 2500 ms, CLS 0.1, TBT 200 ms, each as
the median of the runs. Without the secret the job fails with "VERCEL_AUTOMATION_BYPASS_SECRET is
not set (owner gate G3)". `timeout-minutes: 15`, `permissions: contents: read`.

Why it is built this way (ruling R18): a Preview is a pull request's code, and the bypass secret
must never be reachable from it in CI. So the job never runs on `pull_request_target`, never
checks out or installs the deployed commit (only Chrome fetches the Preview over HTTPS), has no
write permission, and uploads nothing (no `lhci upload`, no artifact, no comment). Cost: a change
to `lighthouserc.json` or the workflow reaches Previews only after it is on `main`, and someone
debugging a failure re-runs Lighthouse locally.

How the bypass works: the secret is **not** sent as a header on every request
(`extraHeaders`), because that would also reach every third-party request the page makes. The
collect step passes it as `LH_BYPASS_SECRET` (masked with `::add-mask::`, never echoed) to
`scripts/lighthouse-bypass.cjs`, lhci's `puppeteerScript`. For each URL the script makes one
navigation to that Preview with `x-vercel-protection-bypass=<secret>` and
`x-vercel-set-bypass-cookie=samesitenone`; Vercel answers with its `_vercel_jwt` cookie, scoped to
the Preview host, and Lighthouse then runs in the same browser carrying only that cookie. As a
second line, `lighthouserc.json` blocks the hosts the CSP allows (`checkout.razorpay.com`,
`api.razorpay.com`, `vercel.com`), so nothing off the Preview host is contacted.

What this does and does not protect: the secret only unlocks Previews (Deployment Protection),
not production or any account. Code running on the Preview itself (the pull request's JavaScript)
can still read the cookie it was given; that is accepted, and R18 keeps PR code from reading the
secret itself in CI. **Rotate `VERCEL_AUTOMATION_BYPASS_SECRET` periodically** (Vercel project
settings, then the same value in the GitHub Actions secret), and at once if a Preview ran code you
did not trust.

```sh
pnpm build && pnpm start        # with the e2e environment, on a free PORT
pnpm exec lhci collect --url=http://localhost:3000/ --numberOfRuns=3 \
  --chromePath="$CHROME_PATH"   # then: pnpm exec lhci assert
```

(`LH_BYPASS_SECRET` is unset locally, so the script does nothing. Needs Chrome (`--chromePath`, because the puppeteer script launches the browser). `scripts/lighthouserc.test.ts` guards the budgets, the
URLs and the no-upload and no-secret-leak rules.) The strict accessibility gate is axe with zero
violations (`e2e/a11y.spec.ts`, in the required `e2e` job); Lighthouse's 0.95 is a second net.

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
