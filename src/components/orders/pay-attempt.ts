/**
 * A browser-side note that this tab opened the gateway for an order (`markTried`), or sent an
 * online payment to the gateway and could not get it confirmed (`payOnline`'s `"unconfirmed"`: Razorpay reported success, but the server did not
 * answer paid). The order page reads it, so a `pending_payment` order that has a payment attempt
 * says "confirming your payment" and never offers "Pay now" or says "payment failed": the
 * webhook or the reconcile job applies the payment (or refunds it), and the page re-reads until
 * the order moves. The server holds no per-attempt record the page could read, so this is the
 * only signal; another device sees the plain unpaid order. Kept in `sessionStorage` for one
 * order at most, for the 60 minutes an unpaid order lives; storage that is blocked reads as no
 * attempt. Nothing here is a payment id or any other secret.
 */
export const PAY_CONFIRMING_STORAGE_KEY = "aarv-pay-confirming-v1";
const KEY = PAY_CONFIRMING_STORAGE_KEY;
/** An unpaid order is cancelled after 60 minutes (`rules`), so the note outlives nothing useful. */
export const CONFIRMING_TTL_MS = 60 * 60_000;

/** `tried`: the gateway was opened for the order, and nothing has said the payment was sent yet. */
type Mark = { number: string; at: number; tried?: true };

function read(): Mark | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (v && typeof v === "object" && "number" in v && "at" in v) {
      const { number, at, tried } = v as Record<string, unknown>;
      if (typeof number === "string" && typeof at === "number") {
        return tried === true ? { number, at, tried } : { number, at };
      }
    }
  } catch {
    // blocked or corrupt storage: no attempt is known
  }
  return null;
}

function write(mark: Mark): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(mark));
  } catch {
    // blocked storage: the order page then shows the plain unpaid order
  }
}

/** The live mark for `number`, if any. */
function live(number: string, nowMs: number): Mark | null {
  const m = read();
  return m !== null && m.number === number && nowMs - m.at < CONFIRMING_TTL_MS ? m : null;
}

/** Records that `number`'s payment was sent but not confirmed. */
export function markConfirming(number: string, nowMs: number = Date.now()): void {
  write({ number, at: nowMs });
}

/** Whether this tab has an unconfirmed payment on `number` that is still inside the order's life. */
export function isConfirming(number: string, nowMs: number = Date.now()): boolean {
  const m = live(number, nowMs);
  return m !== null && !m.tried;
}

/**
 * Records that this tab opened the gateway for `number` (`payOnline`, before it leaves). Back on
 * the order page, an order the server still has unpaid then reads as a payment that did not go
 * through (V2 m2); a later `markConfirming` replaces it.
 */
export function markTried(number: string, nowMs: number = Date.now()): void {
  write({ number, at: nowMs, tried: true });
}

/** Whether this tab opened the gateway for `number`, inside the order's life, with no confirming mark since. */
export function wasTried(number: string, nowMs: number = Date.now()): boolean {
  return live(number, nowMs)?.tried === true;
}

/** Forgets the note once the order has left `pending_payment`. */
export function clearConfirming(number: string): void {
  if (read()?.number !== number) return;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
