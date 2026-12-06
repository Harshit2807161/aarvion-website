/**
 * The checkout's idempotency keys for `POST /api/orders`, kept in `sessionStorage` per cart rev
 * and per set of choices (address, prescription or none, method). The server replays whatever
 * order holds a key, so a key must never outlive the choices it was made for: an identical retry,
 * a double press or a reload gets the same key (one order), changed choices get a new one, and a
 * key whose order was cancelled is dropped (`dropKey`) so the next placement is fresh. When storage
 * is blocked an in-memory copy still covers a double press and a retry in this page.
 */
/**
 * The `sessionStorage` key of the idempotency keys: `{ cartRev, keys }`, one key per set of
 * choices (`choiceOf`) for that cart rev; a new rev starts afresh.
 */
export const CHECKOUT_KEY = "aarv-checkout-v1";
type Keys = { cartRev: number; keys: Record<string, string> };
let memoryKeys: Keys | null = null;

/** The choices a key is made for: address, prescription (or none) and method. */
export const choiceOf = (addressId: string, rxId: string | null, method: string) =>
  `${addressId}|${rxId ?? "none"}|${method}`;

function readKeys(cartRev: number): Keys {
  let stored: Partial<Keys> | null;
  try {
    stored = JSON.parse(sessionStorage.getItem(CHECKOUT_KEY) ?? "null") as typeof stored;
  } catch {
    // Storage blocked or corrupt: the in-memory copy still covers a double press and a retry.
    stored = memoryKeys;
  }
  const keys = stored?.keys;
  return stored?.cartRev === cartRev && keys && typeof keys === "object" && !Array.isArray(keys)
    ? { cartRev, keys: { ...keys } }
    : { cartRev, keys: {} };
}

function writeKeys(k: Keys) {
  memoryKeys = k;
  try {
    sessionStorage.setItem(CHECKOUT_KEY, JSON.stringify(k));
  } catch {
    // As above.
  }
}

/** The idempotency key for these choices on this cart rev: the stored one, else a new one. */
export function checkoutKey(cartRev: number, choice: string): string {
  const k = readKeys(cartRev);
  const key = k.keys[choice];
  if (typeof key === "string") return key;
  k.keys[choice] = crypto.randomUUID();
  writeKeys(k);
  return k.keys[choice];
}

/** Forgets the key for these choices (its order was cancelled), so the next one is fresh. */
export function dropKey(cartRev: number, choice: string) {
  const k = readKeys(cartRev);
  delete k.keys[choice];
  writeKeys(k);
}
