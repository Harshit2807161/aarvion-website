import { describe, expect, it } from "vitest";
import {
  judgeSource,
  previewTarget,
  sourceTrust,
  vercelPreviewUrl,
  VERCEL_BOT,
} from "./lighthouse-target.ts";

const SUFFIX = "-aarvion.vercel.app";
const ok = "https://aarvion-website-git-feat-x-aarvion.vercel.app";

describe("previewTarget (the host pin)", () => {
  it("accepts one label plus the pinned suffix and keeps only the origin", () => {
    expect(previewTarget(ok, SUFFIX)).toEqual({ ok: true, origin: ok });
    expect(previewTarget(`${ok}/`, SUFFIX)).toEqual({ ok: true, origin: ok });
  });

  it("refuses when the owner has not pinned a valid suffix", () => {
    expect(previewTarget(ok, undefined)).toEqual({ ok: false, reason: "host_suffix_unset" });
    expect(previewTarget(ok, "")).toEqual({ ok: false, reason: "host_suffix_unset" });
    for (const bad of [".vercel.app", "-a.example.com", "aarvion.vercel.app", "-a.vercel.app.evil.com", ".*"]) {
      expect(previewTarget(ok, bad)).toEqual({ ok: false, reason: "host_suffix_invalid" });
    }
  });

  it.each([
    ["another team", "https://aarvion-website-a-other.vercel.app"],
    ["no label before the suffix", "https://-aarvion.vercel.app"],
    ["a dotted prefix", "https://a.b-aarvion.vercel.app"],
    ["a suffix trick", `${ok}.evil.com`],
    ["a userinfo trick", "https://aarvion-website-a-aarvion.vercel.app@evil.com"],
    ["http", ok.replace("https", "http")],
    ["a port", `${ok}:8443`],
    ["a path", `${ok}/path`],
    ["a query", `${ok}/?x=1`],
    ["credentials", ok.replace("https://", "https://u:p@")],
    ["not a URL", "nope"],
  ])("refuses %s", (_n, url) => {
    expect(previewTarget(url, SUFFIX).ok).toBe(false);
  });

  it.each([null, 5, {}, "x".repeat(400)])("refuses a non-URL value %#", (v) => {
    expect(previewTarget(v, SUFFIX).ok).toBe(false);
  });

  it("never echoes the value in its reason", () => {
    expect(JSON.stringify(previewTarget("https://secret-looking.evil.com", SUFFIX))).not.toContain("evil");
  });
});

describe("judgeSource (fail closed)", () => {
  const repo = "Harshit2807161/aarvion-website";
  const pr = (assoc: string, head: string | null = repo) => ({
    author_association: assoc,
    head: { repo: head ? { full_name: head } : null },
  });
  const branches = [{ name: "feat/x" }];
  const judge = (pulls: ReturnType<typeof pr>[], b: unknown[] = branches) => judgeSource({ repo, branches: b, pulls });

  it("trusts a branch head with same-repo pull requests by an owner, member or collaborator", () => {
    expect(judge([pr("OWNER"), pr("MEMBER"), pr("COLLABORATOR")])).toBe("trusted");
  });

  it("calls a push before any pull request no_pr, whether or not it is a branch head", () => {
    expect(judge([])).toBe("no_pr");
    expect(judge([], [])).toBe("no_pr");
  });

  it("calls a pull request from another repository, or a deleted one, a fork", () => {
    expect(judge([pr("OWNER", "someone/aarvion-website")], [])).toBe("fork");
    expect(judge([pr("OWNER", null)], [])).toBe("fork");
    expect(judge([pr("OWNER", "a/x"), pr("NONE", "someone/aarvion-website")], [])).toBe("fork");
  });

  it("does not turn a branch head green because only fork pull requests exist (no_pr, an error)", () => {
    expect(judge([pr("OWNER", "someone/aarvion-website")])).toBe("no_pr");
    expect(judge([pr("NONE", null)])).toBe("no_pr");
  });

  it("is not made to skip by a fork pull request aimed at a trusted same-repo commit", () => {
    expect(judge([pr("OWNER"), pr("NONE", "someone/aarvion-website")])).toBe("trusted");
    expect(judge([pr("OWNER"), pr("OWNER", null)])).toBe("trusted");
    expect(judge([pr("NONE"), pr("OWNER", "someone/aarvion-website")])).toBe("untrusted");
  });

  it.each([["CONTRIBUTOR"], ["FIRST_TIME_CONTRIBUTOR"], ["FIRST_TIMER"], ["NONE"], ["MANNEQUIN"]])(
    "calls an outside author on a same-repo branch (%s) untrusted, not a fork",
    (a) => {
      expect(judge([pr("OWNER"), pr(a)])).toBe("untrusted");
    },
  );

  it("calls a commit that is no longer a branch head untrusted, not a fork of any branch of this repository", () => {
    expect(judge([pr("OWNER")], [])).toBe("untrusted");
  });
});

type Route = Record<string, unknown>;
const fakeFetch = (routes: Route, seen: string[] = []) => async (url: string) => {
  const path = url.replace("https://api.github.com", "");
  seen.push(path);
  const hit = routes[path];
  return { ok: hit !== undefined, json: async () => hit };
};
const L = (routes: Route, seen?: string[]) => ({
  token: "t",
  repo: "o/r",
  sha: "abc",
  fetchFn: fakeFetch(routes, seen),
});
const dep = (id: number, environment: string) => ({ id, environment });
const status = (state: string, login: string | null, target_url: string | null) => ({
  state,
  target_url,
  creator: login ? { login } : null,
});
const DEPS = "/repos/o/r/deployments?sha=abc&per_page=100";
const STATUSES = (id: number) => `/repos/o/r/deployments/${id}/statuses?per_page=100`;

describe("vercelPreviewUrl (the Deployments API, not the recorded URL)", () => {
  it("returns the target_url of the Vercel bot's success status on a Preview deployment", async () => {
    const routes = { [DEPS]: [dep(1, "Preview")], [STATUSES(1)]: [status("success", VERCEL_BOT, ok)] };
    expect(await vercelPreviewUrl(L(routes))).toBe(ok);
  });

  it("ignores Production, a success from anyone but the Vercel bot, and non-success states", async () => {
    const evil = "https://evil.example.com";
    const routes = {
      [DEPS]: [dep(1, "Production"), dep(2, "Preview"), dep(3, "Preview"), dep(4, "Preview")],
      [STATUSES(1)]: [status("success", VERCEL_BOT, evil)],
      [STATUSES(2)]: [status("success", "attacker", evil)],
      [STATUSES(3)]: [status("in_progress", VERCEL_BOT, evil)],
      [STATUSES(4)]: [status("success", null, evil)],
    };
    expect(await vercelPreviewUrl(L(routes))).toBeUndefined();
  });

  it("uses only the newest success of a deployment", async () => {
    const routes = {
      [DEPS]: [dep(1, "Preview")],
      [STATUSES(1)]: [status("success", "attacker", "https://evil.example.com"), status("success", VERCEL_BOT, ok)],
    };
    expect(await vercelPreviewUrl(L(routes))).toBeUndefined();
  });

  it("is undefined when the API refuses", async () => {
    expect(await vercelPreviewUrl(L({}))).toBeUndefined();
  });

  it("only asks about the commit it was given", async () => {
    const seen: string[] = [];
    await vercelPreviewUrl(L({ [DEPS]: [] }, seen));
    expect(seen).toEqual([DEPS]);
  });
});

describe("sourceTrust", () => {
  const BR = "/repos/o/r/commits/abc/branches-where-head";
  const PR = "/repos/o/r/commits/abc/pulls?per_page=100";
  const mine = [{ author_association: "OWNER", head: { repo: { full_name: "o/r" } } }];

  it("is trusted for a branch head with a same-repo trusted pull request", async () => {
    expect(await sourceTrust(L({ [BR]: [{ name: "b" }], [PR]: mine }))).toBe("trusted");
  });

  it("names the case: fork, no_pr, stale head, outsider on a same-repo branch", async () => {
    const fork = [{ author_association: "OWNER", head: { repo: { full_name: "x/r" } } }];
    const outsider = [{ author_association: "NONE", head: { repo: { full_name: "o/r" } } }];
    expect(await sourceTrust(L({ [BR]: [{ name: "b" }], [PR]: fork }))).toBe("no_pr");
    expect(await sourceTrust(L({ [BR]: [], [PR]: fork }))).toBe("fork");
    expect(await sourceTrust(L({ [BR]: [{ name: "b" }], [PR]: [] }))).toBe("no_pr");
    expect(await sourceTrust(L({ [BR]: [], [PR]: mine }))).toBe("untrusted");
    expect(await sourceTrust(L({ [BR]: [{ name: "b" }], [PR]: outsider }))).toBe("untrusted");
  });

  it("is unknown (never untrusted, never trusted) when either API call fails", async () => {
    expect(await sourceTrust(L({ [PR]: mine }))).toBe("unknown");
    expect(await sourceTrust(L({ [BR]: [{ name: "b" }] }))).toBe("unknown");
    expect(await sourceTrust(L({ [BR]: { message: "x" }, [PR]: mine }))).toBe("unknown");
  });
});
