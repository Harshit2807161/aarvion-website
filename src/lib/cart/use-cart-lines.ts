"use client";

import { useSyncExternalStore } from "react";
import type { CartLines } from "./cart";
import { cartStore } from "./store";

/** The cart lines, re-rendering on change. The server and the hydration render see `{}`. */
export function useCartLines(): CartLines {
  return useSyncExternalStore(
    cartStore.subscribe,
    cartStore.getSnapshot,
    cartStore.getServerSnapshot,
  );
}

const notPending = () => false;

/** `cartStore.isPending()`, re-rendering on change; false on the server and in the hydration render. */
export function useCartPending(): boolean {
  return useSyncExternalStore(cartStore.subscribe, cartStore.isPending, notPending);
}
