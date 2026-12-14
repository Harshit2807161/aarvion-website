import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTIVITY_STORAGE_KEY, createActivityChannel } from "./activity-channel.ts";

afterEach(() => vi.unstubAllGlobals());

describe("createActivityChannel with BroadcastChannel", () => {
  it("posts a bare kind and delivers only known kinds", () => {
    const sent: unknown[] = [];
    class Fake {
      static last: Fake | undefined;
      onmessage: ((e: { data: unknown }) => void) | null = null;
      constructor(public name: string) {
        Fake.last = this;
      }
      postMessage(m: unknown) {
        sent.push([this.name, m]);
      }
      close() {
        sent.push("closed");
      }
    }
    vi.stubGlobal("BroadcastChannel", Fake);
    const got = vi.fn();
    const ch = createActivityChannel(got);
    ch.post("activity");
    Fake.last!.onmessage!({ data: "stay" });
    Fake.last!.onmessage!({ data: "signedOut" });
    Fake.last!.onmessage!({ data: "bogus" });
    Fake.last!.onmessage!({ data: { kind: "activity" } });
    ch.close();
    expect(sent).toEqual([["aarvion-admin-activity", "activity"], "closed"]);
    expect(got.mock.calls).toEqual([["stay"], ["signedOut"]]);
  });
});

describe("createActivityChannel with the storage fallback", () => {
  function stubStorage() {
    const target = new EventTarget();
    const store = new Map<string, string>();
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("window", target);
    vi.stubGlobal("localStorage", {
      setItem: (k: string, v: string) => store.set(k, v),
    });
    const fire = (key: string, newValue: string | null) =>
      target.dispatchEvent(Object.assign(new Event("storage"), { key, newValue }));
    return { store, fire };
  }

  it("writes a distinct value each time and reads the kind from other tabs' writes", () => {
    const { store, fire } = stubStorage();
    const got = vi.fn();
    const ch = createActivityChannel(got);
    ch.post("activity");
    const first = store.get(ACTIVITY_STORAGE_KEY);
    ch.post("activity");
    expect(first).toMatch(/^activity:/);
    expect(store.get(ACTIVITY_STORAGE_KEY)).not.toBe(first);
    fire(ACTIVITY_STORAGE_KEY, "stay:1:0.5");
    fire(ACTIVITY_STORAGE_KEY, "signedOut:1:0.5");
    fire(ACTIVITY_STORAGE_KEY, "nope:1:0.5");
    fire(ACTIVITY_STORAGE_KEY, null);
    fire("other-key", "activity:1:0.5");
    expect(got.mock.calls).toEqual([["stay"], ["signedOut"]]);
    ch.close();
    fire(ACTIVITY_STORAGE_KEY, "activity:2:0.5");
    expect(got).toHaveBeenCalledTimes(2);
  });

  it("survives blocked storage", () => {
    stubStorage();
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => createActivityChannel(() => {}).post("activity")).not.toThrow();
  });
});
