import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const srcDir = resolve(fileURLToPath(import.meta.url), "../..");

it("exposes only appendAudit and the action list at runtime (append-only: no update or delete API)", async () => {
  expect(Object.keys(await import("./audit")).sort()).toEqual(["AUDIT_ACTIONS", "appendAudit"]);
});

it("lists every action once: the 16 before Phase D, the 18 staff actions, the 4 account actions, the 5 privacy and retention actions", async () => {
  const { AUDIT_ACTIONS } = await import("./audit");
  expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
  expect(AUDIT_ACTIONS).toHaveLength(43);
  expect(AUDIT_ACTIONS).toEqual(
    expect.arrayContaining([
      "auth.login",
      "files.sweep",
      "refund.mismatch",
      "payment.check_blocked",
      "staff.role",
      "staff.status",
      "staff.profile",
      "rx.approve",
      "rx.reject",
      "order.view",
      "order.cod_collected",
      "return.open",
      "return.decide",
      "refund.retry",
      "refund.resolved",
      "payment.mismatch_resolved",
      "payment.check_resolved",
      "product.create",
      "product.update",
      "product.photos",
      "category.update",
      "notify.resend",
      "account.profile",
      "account.marketing",
      "account.channel_add",
      "account.channel_change",
      "privacy.export",
      "privacy.request",
      "privacy.erase",
      "privacy.refuse",
      "retention.run",
    ]),
  );
});

/** The one read-only sibling of `audit.ts` (staff queues): it may name the collection, never write it. */
const READER = "server/audit-read.ts";

it("no other non-test source file touches the audit_logs collection", () => {
  // The data inventory only lists the collection's name and retention; it has no database import.
  const allowed = ["server/audit.ts", "server/privacy/inventory.ts", READER];
  const offenders = globSync("**/*.{ts,tsx}", { cwd: srcDir })
    .filter((f) => !/\.test\.tsx?$/.test(f) && !allowed.includes(f))
    .filter((f) => readFileSync(resolve(srcDir, f), "utf8").includes("audit_logs"));
  expect(offenders).toEqual([]);
});

it("the read-only audit module has no write call", () => {
  const src = readFileSync(resolve(srcDir, READER), "utf8");
  expect(src).not.toMatch(/\.(?:insert|update|replace|delete|bulkWrite|findOneAnd)\w*\s*\(/);
});
