"use client";

import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.queues;

/** What the last action said: shown in its section (or on the order) until the next one. */
export type Said = { kind: "ok" | "error"; text: string };

/**
 * A refusal in the server's own words for its code (every code the queue routes answer has one),
 * else by status. Only a transport failure (status 0) blames the connection.
 */
export function failureText(status: number, error: string): string {
  const known = COPY.errors as Record<string, string>;
  if (status !== 0 && Object.hasOwn(known, error)) return known[error]!;
  if (status === 409) return known.stale!;
  if (status === 429) return known.rate_limited!;
  if (status === 403) return known.forbidden!;
  if (status === 404) return known.not_found!;
  if (status === 400) return known.invalid_request!;
  return status >= 500 ? known.server! : known.network!;
}

/** The last answer: a polite status for a success, an alert for a refusal. */
export function SaidLine({ said }: { said: Said | null }) {
  return (
    <>
      <p className="q-said" role="status">
        {said?.kind === "ok" ? said.text : ""}
      </p>
      {said?.kind === "error" && (
        <p className="q-said bad" role="alert">
          {said.text}
        </p>
      )}
    </>
  );
}
