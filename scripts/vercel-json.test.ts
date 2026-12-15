import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * vercel.json is deploy configuration nothing else tests: a typo in a cron path or schedule
 * silently stops a job (order reconciliation, notifications, the sweep). Pin it here. Adding a
 * cron is one new entry in CRONS; changing the region is a decision for the owner (data
 * residency: Atlas is in Mumbai, so the functions run in bom1).
 */
const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as {
  regions?: string[];
  crons?: { path: string; schedule: string }[];
};

/** `/api/cron/*` routes that must exist, with their schedules (vercel.json, in file order). */
const CRONS = [
  { path: "/api/cron/reconcile", schedule: "*/10 * * * *" },
  { path: "/api/cron/notify", schedule: "* * * * *" },
  { path: "/api/cron/sweep", schedule: "23 * * * *" },
];

describe("vercel.json", () => {
  it("runs functions in Mumbai only", () => {
    expect(config.regions).toEqual(["bom1"]);
  });

  it("schedules exactly the known crons", () => {
    expect(config.crons).toEqual(CRONS);
  });

  it("points every cron at a route that exists", () => {
    for (const { path } of CRONS) {
      const file = new URL(`../src/app${path}/route.ts`, import.meta.url);
      expect(() => readFileSync(file), path).not.toThrow();
    }
  });
});
