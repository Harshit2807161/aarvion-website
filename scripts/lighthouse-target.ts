/**
 * The trusted Lighthouse job's gate (H14; rulings R18 and the security follow-ups). Two decisions
 * are made here, before any secret is touched:
 *
 * 1. Is this run built from code we trust? Only a commit at the head of a branch of this
 *    repository, judged on its same-repository pull requests whenever it has any: each must be by
 *    an OWNER, MEMBER or COLLABORATOR (a fork's pull request on the same commit is not counted). A
 *    fork never gets a Lighthouse run (and so never sees the bypass secret). After adopting a
 *    fork's commit into a branch here, re-run Lighthouse on that branch (owner gate G12).
 * 2. Which Preview URL gets the secret? Never a URL a workflow of the pull request recorded: the
 *    job asks the GitHub Deployments API for the deployment of the commit, takes a `Preview`
 *    deployment whose newest success status was written by the Vercel bot, and uses that status'
 *    `target_url`, and only if its host is `<one label>` + the owner's pinned suffix
 *    (`-<team-slug>.vercel.app`, the repository variable LIGHTHOUSE_PREVIEW_HOST_SUFFIX).
 */

export const VERCEL_BOT = "vercel[bot]";
export const TRUSTED_ASSOCIATIONS = ["OWNER", "MEMBER", "COLLABORATOR"];
const SUFFIX_SHAPE = /^-[a-z0-9][a-z0-9-]*\.vercel\.app$/;
const LABEL_SHAPE = /^[a-z0-9][a-z0-9-]*$/;

export type PreviewTarget = { ok: true; origin: string } | { ok: false; reason: string };

/** Accepts `https://<label><suffix>` only, and keeps only the origin. Reasons are fixed strings. */
export function previewTarget(raw: unknown, hostSuffix: string | undefined): PreviewTarget {
  if (!hostSuffix) return { ok: false, reason: "host_suffix_unset" };
  if (!SUFFIX_SHAPE.test(hostSuffix)) return { ok: false, reason: "host_suffix_invalid" };
  if (typeof raw !== "string" || raw.length > 300) return { ok: false, reason: "bad_url" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "bad_url" };
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return { ok: false, reason: "bad_url" };
  }
  if (url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    return { ok: false, reason: "bad_url" };
  }
  const host = url.hostname;
  const label = host.endsWith(hostSuffix) ? host.slice(0, -hostSuffix.length) : "";
  if (!LABEL_SHAPE.test(label)) return { ok: false, reason: "host_not_allowed" };
  return { ok: true, origin: url.origin };
}

/**
 * `fork`: every pull request comes from another repository (or a deleted one) and the commit is no branch head here. `no_pr`: none yet
 * (a push before the pull request). `untrusted`: an outside author, or not a branch head any more.
 * `unknown`: an API error.
 */
export type Trust = "trusted" | "fork" | "no_pr" | "untrusted" | "unknown";
type PullRequest = { author_association?: string; head?: { repo?: { full_name?: string } | null } | null };

/**
 * Fail closed: trusted only if the commit is the head of a branch of this repository AND at least
 * one pull request contains it AND every such pull request comes from a branch of this repository
 * (its `head.repo`, not the workflow run's repository, which is always this one for a
 * `deployment_status` run) AND every author is an OWNER, MEMBER or COLLABORATOR.
 */
export function judgeSource(input: { repo: string; branches: unknown[]; pulls: PullRequest[] }): Trust {
  if (input.pulls.length === 0) return "no_pr";
  // Fork pull requests pointing at a same-repo commit cannot make it skip: judge the same-repo ones.
  const own = input.pulls.filter((pr) => pr?.head?.repo?.full_name === input.repo);
  // Green skip only for a commit that lives only in a fork. A branch head here with fork PRs alone
  // may be a collaborator's branch that has no PR yet: an outsider must not turn its check green.
  if (own.length === 0) return input.branches.length === 0 ? "fork" : "no_pr";
  if (input.branches.length === 0) return "untrusted";
  if (own.some((pr) => !TRUSTED_ASSOCIATIONS.includes(pr.author_association ?? "NONE"))) return "untrusted";
  return "trusted";
}

type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;
type Deployment = { id: number; environment: string };
type DeploymentStatus = { state: string; target_url: string | null; creator: { login: string } | null };

export type Lookup = { token: string; repo: string; sha: string; fetchFn?: Fetch };

async function getJson<T>(path: string, l: Lookup): Promise<T | undefined> {
  const doFetch = l.fetchFn ?? (fetch as unknown as Fetch);
  const res = await doFetch(`https://api.github.com${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${l.token}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  return res.ok ? ((await res.json()) as T) : undefined;
}

/** Looks up the commit's branches and pull requests. Any API error is "unknown", never "untrusted". */
export async function sourceTrust(l: Lookup): Promise<Trust> {
  const branches = await getJson<unknown[]>(`/repos/${l.repo}/commits/${l.sha}/branches-where-head`, l);
  const pulls = await getJson<PullRequest[]>(`/repos/${l.repo}/commits/${l.sha}/pulls?per_page=100`, l);
  if (!Array.isArray(branches) || !Array.isArray(pulls)) return "unknown";
  return judgeSource({ repo: l.repo, branches, pulls });
}

/** The success `target_url` the Vercel bot recorded for a Preview deployment of the commit. */
export async function vercelPreviewUrl(l: Lookup): Promise<string | undefined> {
  const deployments = await getJson<Deployment[]>(
    `/repos/${l.repo}/deployments?sha=${l.sha}&per_page=100`,
    l,
  );
  for (const d of deployments ?? []) {
    if (typeof d.environment !== "string" || !d.environment.startsWith("Preview")) continue;
    const statuses = await getJson<DeploymentStatus[]>(
      `/repos/${l.repo}/deployments/${d.id}/statuses?per_page=100`,
      l,
    );
    // Newest first. Only the newest success counts, and only if the Vercel bot wrote it.
    const success = (statuses ?? []).find((s) => s.state === "success");
    if (success?.creator?.login === VERCEL_BOT && success.target_url) return success.target_url;
  }
  return undefined;
}
