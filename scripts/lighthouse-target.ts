/**
 * Decides whether a recorded Preview URL may receive the Lighthouse bypass secret (H14, rulings
 * R18 and its follow-up). The recorded file comes from a workflow that ran a pull request's
 * commit, so it is untrusted: the secret goes only to an `https://<host>` whose host fully
 * matches the project's Preview pattern (the owner's repository variable
 * `LIGHTHOUSE_PREVIEW_HOST_REGEX`) and ends in `.vercel.app`. Nothing else in the URL is kept.
 */

export type PreviewTarget = { ok: true; origin: string } | { ok: false; reason: string };

export function previewTarget(recorded: unknown, hostRegex: string | undefined): PreviewTarget {
  // Reasons are fixed strings: the recorded value is never echoed.
  if (!hostRegex) return { ok: false, reason: "host_pattern_unset" };
  let pattern: RegExp;
  try {
    pattern = new RegExp(`^(?:${hostRegex})$`);
  } catch {
    return { ok: false, reason: "host_pattern_invalid" };
  }
  const keys =
    typeof recorded === "object" && recorded !== null ? Object.keys(recorded) : ["?"];
  const raw = (recorded as { url?: unknown } | null)?.url;
  if (keys.join() !== "url" || typeof raw !== "string" || raw.length > 300) {
    return { ok: false, reason: "bad_record" };
  }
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
  if (!url.hostname.endsWith(".vercel.app") || !pattern.test(url.hostname)) {
    return { ok: false, reason: "host_not_allowed" };
  }
  return { ok: true, origin: url.origin };
}
