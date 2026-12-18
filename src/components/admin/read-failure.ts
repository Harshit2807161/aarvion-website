import { ADMIN_COPY } from "./admin-copy";

/** What a failed `adminFetch` read reports: its status (0 when nothing answered) and code. */
export type ReadFailure = { status: number; error: string };

const CODE = /^[a-z_]{1,40}$/;

/**
 * The words for a list or page read of `what` ("The prescriptions") that failed, by what
 * answered, as the D18 D and D21 B rulings word the order page, the audit trail and the staff
 * list: the connection only when nothing answered, wait on a 429, the server on a 5xx, access on
 * a 403, and any other refusal by its code (its status when the body had no code).
 */
export function readFailureText(what: string, f: ReadFailure): string {
  const W = ADMIN_COPY.readFailure;
  if (f.status === 0) return W.network(what);
  if (f.status === 429) return W.limited(what);
  if (f.status >= 500) return W.server(what);
  if (f.status === 403) return W.forbidden(what);
  return W.refused(what, f.error !== "network" && CODE.test(f.error) ? f.error : String(f.status));
}
