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
| `e2e` | `playwright install --with-deps chromium`, `pnpm db:up`, `pnpm db:indexes`, `pnpm seed`, `pnpm test:e2e` | `MONGODB_DB=aarvion_e2e`, `CI=true`; uploads the `playwright-report` artifact on failure (7 days); one retry (`retries: 1`), and the job summary's "E2E flaky tests" section lists every test that needed it, without failing the job ([testing.md](testing.md)) |
| `e2e-browsers` | `playwright install --with-deps firefox webkit`, `pnpm db:up`, `pnpm db:indexes`, `pnpm seed`, `playwright test --project=firefox --project=webkit` | `E2E_BROWSERS=all` adds those two projects (only `e2e/admin-viewer.spec.ts`, the prescription viewer, and `e2e/rails-layout.spec.ts`, the home rails' widths, run on them); timeout 25 min. Not in the merge gate's nine: a failure still blocks review. Real Safari: H16's preview smoke |

**`.github/workflows/pr-guards.yml`** runs when a PR is opened, edited, synchronised or
reopened.

| Job id | Checks |
| --- | --- |
| `pr-title` | Conventional Commit title (`amannn/action-semantic-pull-request@v6`); types `feat fix refactor test docs chore perf ci build` |
| `branch-name` | `^(feat\|fix\|chore\|ci\|test\|docs\|refactor\|perf\|build)/[a-z0-9-]+$`; `dependabot/**` allowed |
| `pr-size` | `scripts/pr-size.ts` against `origin/<base>`; fails over 1000 changed lines |

**Lighthouse (`lighthouse-preview.yml` then `lighthouse.yml`, H14)** runs Lighthouse (mobile preset,
3 runs, median) on six URLs of a successful Vercel Preview. It is **not a required check yet** and
is **inert until the owner sets up Vercel** (owner steps below).

| Workflow | Trigger | Holds | Does |
| --- | --- | --- | --- |
| `lighthouse-preview.yml` (job `notify`) | `deployment_status`, state `success`, environment starts with `Preview` | nothing: no secret, no variable, no permission | nothing but trigger the second workflow |
| `lighthouse.yml` (job `lighthouse`) | `workflow_run` of "Lighthouse preview", successful, started by `deployment_status` | `LHCI_BYPASS_SECRET` (from the `lighthouse` Environment); `contents: read`, `deployments: read`, `pull-requests: read`, `statuses: write` | gates, then `lhci collect` and `lhci assert`, then posts a commit status `lighthouse` on the deployed commit |

**Why two workflows (rulings R18 and its follow-ups).** For `deployment_status`, GitHub runs the
workflow file **of the deployed commit**, so a pull request can edit it, and it runs with whatever
secrets GitHub gives that event. The first workflow therefore holds nothing and passes nothing on.
`workflow_run` always runs the workflow file from the **default branch**, so a pull request cannot
change the second one. It never reads anything the first run produced:

1. **Trusted source only, fail closed** (`scripts/lighthouse-gate-run.ts`, `judgeSource`). All of
   these must hold: the commit is the head of at least one branch of **this repository**
   (`commits/<sha>/branches-where-head`); at least one pull request contains it
   (`commits/<sha>/pulls`); at least one has `head.repo.full_name` equal to this repository
   (`workflow_run.head_repository` is **not** used: for a `deployment_status` run it is always this
   repository); and every such same-repo pull request's `author_association` is OWNER, MEMBER or COLLABORATOR. **Fork pull
   requests get no Lighthouse run**: the job posts `lighthouse` = success "Skipped: fork pull request"
   only for a confirmed fork (every pull request on the commit has another or a deleted head
   repository; fork pull requests next to a same-repo one are ignored, so they cannot suppress a run, and only when the commit is no branch head here: a branch head with fork pull requests alone counts as "no PR yet") and stops before any secret is used; it never overwrites an earlier failure or error
   status (it reads the combined `commits/<sha>/status`). Every other refusal posts `error` with a
   fixed hint: "Open a PR, then re-run Lighthouse" (a push before its pull request),
   "Needs a maintainer re-run" (an outside author on a same-repo branch, or a commit that is no
   longer a branch head). A failed API lookup or gate failure also posts `error`, never success.
   Re-running the workflow re-evaluates against the live API.
   Runs are serialized per commit (`concurrency`).
2. **The Preview URL comes from the GitHub Deployments API** (`vercelPreviewUrl`): a `Preview*`
   deployment of the commit whose newest success status was written by `vercel[bot]`; that status'
   `target_url` is used. The URL must be `https://<one label>` plus the owner's pinned suffix
   (repository variable `LIGHTHOUSE_PREVIEW_HOST_SUFFIX`, `-<team-slug>.vercel.app`; no port, path,
   query or credentials). Without the variable the job fails with a message naming gate G3.
3. The status is posted for that same commit only (`workflow_run.head_sha`).
4. The job checks out the default branch (never the deployed commit) with no persisted credentials,
   uses no dependency cache, uploads and downloads no artifact, and pins every action by commit SHA
   (update the SHA and the `# vN` comment together; it is the one workflow that holds a deployment
   secret).

**How the bypass works.** The secret is never `extraHeaders` (that goes to every request, third
parties included), never a query parameter, and **never in Chrome's environment**: one small step
writes `LHCI_BYPASS_SECRET` (masked) to a `0600` file, `scripts/lighthouse-bypass.cjs` (lhci's
`puppeteerScript`) reads it once and deletes it, and a last step removes it again if it is still
there. The script turns request interception on, sends `x-vercel-protection-bypass` and
`x-vercel-set-bypass-cookie: true` on exactly one request, the first navigation to the Preview's
`/robots.txt` (plain text, so no pull-request script runs while the secret is in play), and aborts
every request to another host. Vercel answers with `_vercel_jwt`, a cookie for that host only;
lhci keeps one browser for all URLs, so Lighthouse then runs carrying only the cookie.
`lighthouserc.json` also blocks the CSP's third-party hosts and the Vercel toolbar
(`checkout.razorpay.com`, `api.razorpay.com`, `vercel.com`, `vercel.live`). Chrome runs with its
sandbox on; the job lifts Ubuntu's AppArmor restriction on unprivileged user namespaces
(`kernel.apparmor_restrict_unprivileged_userns=0`) on the throwaway runner so it can.

**What it does not protect.** The secret only unlocks Previews of this project, not production or
any account. The Preview's own server sees the headers of that one request, so a Preview built
from untrusted code could capture the secret; the gate above keeps such code (forks, outside
authors) from ever receiving it, and the secret is dedicated and rotated. A pull request's own
`.github/workflows/*.yml` still runs on its deployment event with that event's secrets (platform
behavior): never authorize a fork's deployment without reading its `.github/` diff.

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
   diff.**
2. G3: in the project's "Protection Bypass for Automation" create a **separate** secret for
   Lighthouse (note "Lighthouse CI") and make sure it is **not** the one exposed to deployments as
   `VERCEL_AUTOMATION_BYPASS_SECRET` (Vercel exposes one secret per project to every deployment's
   code). Create the GitHub Environment `lighthouse` (Settings, Environments); it may already
   exist, because GitHub auto-creates a referenced Environment **with no branch policy** on the
   first run, so either way set its **deployment branches to the default branch only BEFORE adding
   the secret**. Confirm that no repository or organization secret named `LHCI_BYPASS_SECRET`
   exists (a fork's `deployment_status` workflow could read one without any Environment). Store
   the secret in the Environment as
   `LHCI_BYPASS_SECRET`, **not** as a repository secret: then a fork commit's own
   `deployment_status` workflow cannot read it. (`lighthouse.yml` declares `environment: lighthouse`;
   agents do not create it, it is a repository setting.)
3. G3: set the repository variable `LIGHTHOUSE_PREVIEW_HOST_SUFFIX` (Settings, Secrets and
   variables, Actions, Variables) to `-<team-slug>.vercel.app`, the suffix of this team's Preview
   hosts.
4. G3 check, once Previews exist: that Vercel's deployment statuses are written by `vercel[bot]`
   (the gate trusts only that login, `VERCEL_BOT` in `scripts/lighthouse-target.ts`), that the
   bypass redirect sets `_vercel_jwt`, and that Chrome's sandbox starts on the runner.
5. G4: the Preview database is seeded and indexed.
6. G12: add `lighthouse` to branch protection's required checks (it is a commit status written by
   the job) and to `scripts/merge-gate.sh` in the same change.
7. Rotate `LHCI_BYPASS_SECRET` periodically (Vercel, then the Environment secret), and at once if a
   Preview ran code you did not trust.

To debug a failure, run Lighthouse locally against a build (no secret needed: the script does
nothing without `LHCI_BYPASS_SECRET_FILE`):

```sh
pnpm build && pnpm start        # with the e2e environment, on a free PORT
pnpm exec lhci collect --url=http://localhost:3000/ --numberOfRuns=3 \
  --chromePath="$CHROME_PATH"   # then: pnpm exec lhci assert
```

`scripts/lighthouserc.test.ts`, `lighthouse-target.test.ts` and `lighthouse-bypass.test.ts` guard
the budgets, the URLs, the SEO rule, the gate, the host pin and both workflows' secret handling.

## pr-size

`pnpm pr-size origin/main` sums added and deleted lines from `git diff --numstat
origin/main...HEAD`, skipping:

- `pnpm-lock.yaml`, `data/**`, `docs/superpowers/**`, `docs/decisions/**`, `public/**` (since #48), `assets/*/provenance/*.json`,
  `assets/fonts/*.txt` (font licences, since #57);
- `**/*.webp`, `**/*.png`, `**/*.svg` and binary rows;
- files whose first line contains `@generated shadcn`.

Everything else counts, including `docs/dev/**`, `docs/plan/**`, `AGENTS.md`, `CHANGELOG.md`,
`scripts/merge-gate.sh` and tests. Because `public/**` is excluded, keep code out of `public/`:
it would not be counted. **Every PR must pass it, docs included** (owner, 2026-11-18, when the
1,740-line docs PR #47 was split; recorded in `docs/decisions/rulings.md`).
Earlier phases treated it as advisory and let a few PRs land over 400 by ruling
(`docs/decisions/phase-ca-ledger.md`); that no longer applies. A PR over 1000 is split along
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
