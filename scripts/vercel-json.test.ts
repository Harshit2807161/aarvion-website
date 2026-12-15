import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = JSON.parse(
  readFileSync(new URL("../vercel.json", import.meta.url), "utf8"),
) as { crons: { path: string; schedule: string }[] };

describe("vercel.json", () => {
  it("pins every cron entry (a change here must update docs/dev/deploy.md)", () => {
    expect(config.crons).toEqual([
      { path: "/api/cron/reconcile", schedule: "*/10 * * * *" },
      { path: "/api/cron/notify", schedule: "* * * * *" },
      { path: "/api/cron/sweep", schedule: "23 * * * *" },
      { path: "/api/cron/retention", schedule: "41 2 * * *" },
    ]);
  });
});
