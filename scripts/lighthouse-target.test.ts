import { describe, expect, it } from "vitest";
import { previewTarget } from "./lighthouse-target.ts";

const RE = "aarvion-website-[a-z0-9-]+-aarvion\\.vercel\\.app";
const ok = "https://aarvion-website-git-feat-x-aarvion.vercel.app";
const rec = (url: unknown) => ({ url });

describe("previewTarget", () => {
  it("accepts the project's Preview host and keeps only the origin", () => {
    expect(previewTarget(rec(ok), RE)).toEqual({ ok: true, origin: ok });
    expect(previewTarget(rec(`${ok}/`), RE)).toEqual({ ok: true, origin: ok });
  });

  it("refuses when the owner has not set the host pattern", () => {
    expect(previewTarget(rec(ok), undefined)).toEqual({ ok: false, reason: "host_pattern_unset" });
    expect(previewTarget(rec(ok), "")).toEqual({ ok: false, reason: "host_pattern_unset" });
    expect(previewTarget(rec(ok), "(")).toEqual({ ok: false, reason: "host_pattern_invalid" });
  });

  it.each([
    ["another host", "https://evil.example.com"],
    ["another vercel.app project", "https://other-app-aarvion.vercel.app"],
    ["a suffix trick", `${ok}.evil.com`],
    ["a prefix trick", "https://evil.com@aarvion-website-a-aarvion.vercel.app.evil.com"],
    ["a userinfo trick", `https://aarvion-website-a-aarvion.vercel.app@evil.com`],
    ["http", ok.replace("https", "http")],
    ["a port", `${ok}:8443`],
    ["a path", `${ok}/path`],
    ["a query", `${ok}/?x=1`],
    ["credentials", ok.replace("https://", "https://u:p@")],
  ])("refuses %s", (_n, url) => {
    expect(previewTarget(rec(url), RE).ok).toBe(false);
  });

  it("refuses a host outside vercel.app even when the pattern allows it", () => {
    expect(previewTarget(rec("https://aarvion-website-a.example.com"), ".*").ok).toBe(false);
  });

  it.each([null, "x", 5, {}, { url: 5 }, { url: ok, extra: 1 }, { url: "x".repeat(400) }])(
    "refuses a bad record %#",
    (r) => {
      expect(previewTarget(r, RE).ok).toBe(false);
    },
  );

  it("never echoes the recorded value in its reason", () => {
    const r = previewTarget(rec("https://secret-looking.evil.com"), RE);
    expect(JSON.stringify(r)).not.toContain("evil");
  });
});
