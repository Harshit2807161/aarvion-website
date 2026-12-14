/**
 * Tells the other admin tabs of this browser that the staff member is active. Every tab runs its
 * own idle clock, but the session is shared: an idle tab that signs out would end the session of
 * someone busy in another tab. So activity in any tab resets every tab's clock, and a tab signs
 * out only when no tab has seen activity for the whole window.
 *
 * `BroadcastChannel` where it exists; otherwise a `localStorage` write, which the `storage`
 * event delivers to the other tabs (never to the writer). Messages carry no data, only a kind:
 * `activity` and `stay` reset the idle clocks; `signedOut` (a confirmed sign-out) makes every
 * other tab drop its admin UI and data at once.
 */
export type ActivityKind = "activity" | "stay" | "signedOut";
export type ActivityChannel = { post(kind: ActivityKind): void; close(): void };

export const ACTIVITY_CHANNEL = "aarvion-admin-activity";
export const ACTIVITY_STORAGE_KEY = "aarvion:admin-activity";

const isKind = (v: unknown): v is ActivityKind =>
  v === "activity" || v === "stay" || v === "signedOut";

export function createActivityChannel(onMessage: (kind: ActivityKind) => void): ActivityChannel {
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(ACTIVITY_CHANNEL);
    channel.onmessage = (e: MessageEvent) => {
      if (isKind(e.data)) onMessage(e.data);
    };
    return { post: (kind) => channel.postMessage(kind), close: () => channel.close() };
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key !== ACTIVITY_STORAGE_KEY || e.newValue === null) return;
    const kind = e.newValue.split(":")[0];
    if (isKind(kind)) onMessage(kind);
  };
  window.addEventListener("storage", onStorage);
  return {
    post(kind) {
      try {
        // The suffix makes every write a change, so the event fires even for the same kind twice.
        localStorage.setItem(ACTIVITY_STORAGE_KEY, `${kind}:${Date.now()}:${Math.random()}`);
      } catch {
        // Storage blocked: this tab then has only its own clock, as before.
      }
    },
    close: () => window.removeEventListener("storage", onStorage),
  };
}
