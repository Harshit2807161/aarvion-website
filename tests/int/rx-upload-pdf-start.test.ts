import { afterEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { getDeps } from "@/server/deps";
import { peekStaging, PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { pdf } from "../helpers/rx-fixtures";
import { finish, NOW, setupRxUploadHarness, stage, uid } from "../helpers/rx-upload";

/**
 * The real PDF scan, with a worker that fails to start once (as on a cold or overloaded instance).
 * Every other worker is node's own, so the retry runs the real pdf-lib parse.
 */
const start = vi.hoisted(() => ({ failures: 0 }));
vi.mock("node:worker_threads", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:worker_threads")>();
  const { EventEmitter } = await import("node:events");
  function Worker(file: string, options: object) {
    if (start.failures > 0) {
      start.failures--;
      const failed = Object.assign(new EventEmitter(), { terminate: async () => 0 });
      setImmediate(() => failed.emit("error", new Error("worker failed to start")));
      return failed;
    }
    return new real.Worker(file, options);
  }
  return { ...real, Worker };
});

setupRxUploadHarness();
afterEach(() => (start.failures = 0));

describe("finishRxUpload: a PDF worker that fails to start", () => {
  it("answers busy, keeps the staged file and the slot, and the retry stores the PDF", async () => {
    const userId = uid();
    const started = await stage(userId, pdf({ pages: 2 }));
    start.failures = 1;
    expect(await finish(userId, started.stagingId)).toEqual({ ok: false, error: "busy" });
    expect(await getDeps().files.get(started.key)).not.toBeNull();
    expect(await peekStaging(started.stagingId, userId, NOW)).not.toBeNull();
    const db = await getDb();
    expect(await db.collection(PRESCRIPTIONS_COLLECTION).countDocuments()).toBe(0);

    const retried = await finish(userId, started.stagingId);
    expect(retried.ok).toBe(true);
    const [record] = await db.collection(PRESCRIPTIONS_COLLECTION).find().toArray();
    expect(record).toMatchObject({ file: { kind: "pdf", pages: 2 } });
  });
});
