import { expect, it, vi } from "vitest";

/**
 * The control for `instrumentation-client.test.ts`: without the switch, building the first Zod
 * object schema does call `new Function("")`. If this stops failing the way it should (Zod stops
 * probing, or the stub stops seeing the call), the other test is proving nothing. It is its own
 * file so it runs in its own worker, with Zod's cached probe not yet used.
 */
it("Zod probes with new Function before anything turns the probe off", async () => {
  const calls: unknown[][] = [];
  vi.stubGlobal(
    "Function",
    new Proxy(globalThis.Function, {
      construct(target, args, newTarget) {
        calls.push(args);
        return Reflect.construct(target, args, newTarget);
      },
    }),
  );
  const { z } = await import("zod");
  z.object({ a: z.string() });
  expect(calls).toContainEqual([""]);
});
