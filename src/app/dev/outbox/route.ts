import { connection } from "next/server";
import { jsonResponse } from "@/server/http";
import { requireDevRoute } from "@/server/dev-only";
import { getDeps } from "@/server/deps";
import { readOutbox } from "@/server/providers/outbox";
import { outboxPage } from "./page-html";

// requireDevRoute() runs after connection(), so the 404 decision uses the request-time
// environment, not the build's.
export async function GET(req: Request): Promise<Response> {
  await connection();
  requireDevRoute();
  const to = new URL(req.url).searchParams.get("to");
  // A browser asks for HTML and gets a page to read; scripts and tests get the JSON below.
  if (req.headers.get("accept")?.includes("text/html")) {
    const typed = to?.trim() || null;
    const who = typed && /^[6-9]\d{9}$/.test(typed) ? `+91${typed}` : typed;
    const html = outboxPage(who, who ? await readOutbox(who) : [], getDeps().now());
    return new Response(html, {
      headers: { "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8" },
    });
  }
  if (!to) return jsonResponse({ error: "missing_to" }, { status: 400 });
  const messages = await readOutbox(to);
  return jsonResponse({
    messages: messages.map(({ channel, to, createdAt, payload }) => ({
      channel,
      to,
      createdAt,
      payload,
    })),
  });
}
