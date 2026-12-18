import { expect, it, vi } from "vitest";
import { recordingFunction } from "../tests/helpers/client-server-imports";

/**
 * The control for `zod-jitless.test.ts` and `zod-store-guard.test.ts`: without the switch, building the first Zod
 * object schema does call `new Function("")`. If this stops failing the way it should (Zod stops
 * probing, or the stub stops seeing the call), those two prove nothing. It is its own
 * file so it runs in its own worker, with Zod's cached probe not yet used.
 */
it("Zod probes with new Function before anything turns the probe off", async () => {
  const calls: unknown[][] = [];
  vi.stubGlobal("Function", recordingFunction(calls));
  const { z } = await import("zod");
  z.object({ a: z.string() });
  expect(calls).toContainEqual([""]);
});
