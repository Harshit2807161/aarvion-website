import { globSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * Every write to `notifications` goes through the outbox store (`src/server/notifications/
 * outbox.ts`), whose writes are all conditional (an upsert on `dedupeKey`, a claim on `pending`, a
 * settle on `sending` and its lease), so no message is sent twice or settled by a stale claim. Any
 * other file in `src/` or `scripts/` that names the collection and calls a write method fails here.
 * Tests are not scanned: they seed raw documents on purpose (`seedNotification`).
 */
const STORE = "src/server/notifications/outbox.ts";

const root = resolve(fileURLToPath(import.meta.url), "../../../..");
const NAMES_COLLECTION =
  /NOTIFICATIONS_COLLECTION|collection(?:<[^>]*>)?\(\s*["'`]notifications["'`]\s*\)/;
const WRITES =
  /\.(?:updateOne|updateMany|findOneAndUpdate|findOneAndReplace|replaceOne|insertOne|insertMany|bulkWrite|deleteOne|deleteMany|findOneAndDelete)\s*\(/;

const writesNotifications = (src: string) => NAMES_COLLECTION.test(src) && WRITES.test(src);

it("detects a write to the notifications collection by constant or by name", () => {
  expect(writesNotifications("db.collection(NOTIFICATIONS_COLLECTION).updateOne({}, {});")).toBe(
    true,
  );
  expect(writesNotifications('db.collection("notifications").deleteMany({});')).toBe(true);
  expect(writesNotifications('db.collection("notifications").find({});')).toBe(false);
  expect(writesNotifications('db.collection("orders").updateOne({}, {});')).toBe(false);
});

it("no file but the outbox store writes to the notifications collection", () => {
  const files = globSync(["src/**/*.{ts,tsx}", "scripts/**/*.{ts,mjs}"], { cwd: root })
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .map((f) => relative(root, resolve(root, f)));
  expect(files).toContain(STORE);
  const violations = files.filter(
    (f) => f !== STORE && writesNotifications(readFileSync(resolve(root, f), "utf8")),
  );
  expect(violations).toEqual([]);
});
