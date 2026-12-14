/**
 * The trusted Lighthouse job's gate (H14; rulings R18 and the security follow-ups). Two decisions
 * are made here, before any secret is touched:
 *
 * 1. Is this run built from code we trust? Only a branch of this repository, and only when every
 *    pull request on the commit was opened by an OWNER, MEMBER or COLLABORATOR. A fork never gets
 *    a Lighthouse run (and so never sees the bypass secret).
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

/** Same repository (no fork) and every pull request author trusted. No pull request is fine. */
export function isTrustedSource(input: {
  headRepo: string | undefined;
  repo: string;
  associations: string[];
}): boolean {
  if (!input.headRepo || input.headRepo !== input.repo) return false;
  return input.associations.every((a) => TRUSTED_ASSOCIATIONS.includes(a));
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

/** The `author_association` of every pull request that contains the commit. */
export async function pullRequestAssociations(l: Lookup): Promise<string[] | undefined> {
  const prs = await getJson<{ author_association?: string }[]>(
    `/repos/${l.repo}/commits/${l.sha}/pulls?per_page=100`,
    l,
  );
  return prs?.map((p) => p.author_association ?? "NONE");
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
