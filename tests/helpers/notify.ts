/** A recorded request made through `fakeFetch`; the body is parsed JSON (or null). */
export type FakeRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

/** What the fake answers: a status and JSON body, or an error to reject with. */
export type FakeReply = { status: number; json?: unknown } | { reject: unknown };

/**
 * A `fetch` stand-in for the notification adapters: it records every request and answers each one
 * with the next reply (the last one repeats). Tests inject it as `fetchImpl`, so no network and no
 * MSW are needed.
 */
export function fakeFetch(...replies: FakeReply[]) {
  const requests: FakeRequest[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const raw = typeof init?.body === "string" ? init.body : null;
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      body: raw === null ? null : JSON.parse(raw),
    });
    const reply = replies[Math.min(requests.length - 1, replies.length - 1)];
    if (!reply) throw new Error("fakeFetch: no reply configured");
    if ("reject" in reply) throw reply.reject;
    return new Response(reply.json === undefined ? null : JSON.stringify(reply.json), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetch: impl, requests };
}
