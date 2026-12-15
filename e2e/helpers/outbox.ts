import { type APIRequestContext, expect } from "@playwright/test";

/**
 * The dev outbox and the notification cron, for the specs that read what an order sent. The mock
 * email and SMS providers write to `dev_outbox`, which `/dev/outbox?to=` lists oldest first.
 */

export type OutboxMessage = {
  channel: "sms" | "email";
  to: string;
  payload: { subject?: string; html?: string; text?: string; templateId?: string };
};

export async function readOutbox(request: APIRequestContext, to: string): Promise<OutboxMessage[]> {
  const res = await request.get(`/dev/outbox?to=${encodeURIComponent(to)}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { messages: OutboxMessage[] }).messages;
}

/** `GET /api/cron/notify` as Vercel Cron calls it. The secret comes from `playwright.config.ts`. */
export async function runNotifyCron(request: APIRequestContext): Promise<void> {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("CRON_SECRET is not set: playwright.config.ts generates it");
  const res = await request.get("/api/cron/notify", {
    headers: { authorization: `Bearer ${secret}` },
  });
  expect(res.status()).toBe(200);
}

/**
 * Runs the cron until `match` finds a message for `to`, and returns it. A run that another worker's
 * cron overlaps may find the notification already claimed (its message lands a moment later), so
 * this polls with the cron instead of trusting one run.
 */
export async function cronUntilDelivered(
  request: APIRequestContext,
  to: string,
  match: (m: OutboxMessage) => boolean,
): Promise<OutboxMessage> {
  let found: OutboxMessage | undefined;
  await expect
    .poll(
      async () => {
        await runNotifyCron(request);
        found = (await readOutbox(request, to)).find(match);
        return found !== undefined;
      },
      { timeout: 30_000, intervals: [250, 500, 1_000] },
    )
    .toBe(true);
  return found!;
}
