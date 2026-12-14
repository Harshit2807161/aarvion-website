import { describe, expect, it } from "vitest";
import {
  isTrustedSource,
  previewTarget,
  pullRequestAssociations,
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

describe("isTrustedSource (no forks, trusted authors)", () => {
  const repo = "Harshit2807161/aarvion-website";
  it("accepts a branch of this repository by an owner, member or collaborator, or with no PR", () => {
    expect(isTrustedSource({ headRepo: repo, repo, associations: [] })).toBe(true);
    expect(isTrustedSource({ headRepo: repo, repo, associations: ["OWNER", "MEMBER", "COLLABORATOR"] })).toBe(true);
  });

  it.each([["CONTRIBUTOR"], ["FIRST_TIME_CONTRIBUTOR"], ["FIRST_TIMER"], ["NONE"], ["MANNEQUIN"]])(
    "refuses a pull request by %s",
    (a) => {
      expect(isTrustedSource({ headRepo: repo, repo, associations: ["OWNER", a] })).toBe(false);
    },
  );

  it("refuses a fork or an unknown head repository", () => {
    expect(isTrustedSource({ headRepo: "someone/aarvion-website", repo, associations: [] })).toBe(false);
    expect(isTrustedSource({ headRepo: undefined, repo, associations: [] })).toBe(false);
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

describe("pullRequestAssociations", () => {
  it("lists each pull request's author_association, NONE when missing", async () => {
    const routes = { "/repos/o/r/commits/abc/pulls?per_page=100": [{ author_association: "OWNER" }, {}] };
    expect(await pullRequestAssociations(L(routes))).toEqual(["OWNER", "NONE"]);
  });

  it("is undefined when the API refuses, which the gate treats as untrusted", async () => {
    expect(await pullRequestAssociations(L({}))).toBeUndefined();
  });
});
