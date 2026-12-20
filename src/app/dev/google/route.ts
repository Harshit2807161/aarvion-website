import { connection } from "next/server";
import { requireDevRoute } from "@/server/dev-only";
import { getDeps } from "@/server/deps";
import { HttpError, withErrors } from "@/server/http";
import { requireEnv } from "@/server/env";
import { fakeGoogleCode } from "@/server/providers/fake-google";

const ASKED = ["state", "nonce", "code_challenge", "redirect_uri"] as const;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The stand-in for Google's own page: pick who signs in, then go back as Google would. */
function page(q: URLSearchParams): Response {
  const hidden = ASKED.map(
    (k) => `<input type="hidden" name="${k}" value="${escapeHtml(q.get(k) ?? "")}">`,
  ).join("");
  const field = (name: string, label: string, value: string) =>
    `<p><label>${label} <input name="${name}" value="${value}"></label></p>`;
  return new Response(
    `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Test Google sign-in (dev)</title>
<main><h1>Test Google sign-in</h1><form action="/dev/google">${hidden}
${field("email", "Email", "asha.test@gmail.com")}${field("name", "Name", "Asha Rao")}${field("hd", "Workspace domain", "")}
<p><label><input type="checkbox" name="verified" value="1" checked> Email verified</label></p>
<button name="choice" value="continue">Continue</button> <button name="choice" value="cancel">Cancel</button>
</form></main></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

const handle = withErrors(async (req) => {
  const q = new URL(req.url).searchParams;
  const redirectUri = new URL("/api/auth/google/callback", requireEnv("APP_URL")).href;
  // Like Google: only the registered address, so this is never an open redirect.
  if (getDeps().google?.kind !== "fake" || q.get("redirect_uri") !== redirectUri) {
    throw new HttpError(404, "not_found");
  }
  const choice = q.get("choice");
  if (choice === null) return page(q);
  const back = new URL(redirectUri);
  back.searchParams.set("state", q.get("state") ?? "");
  if (choice === "cancel") back.searchParams.set("error", "access_denied");
  else {
    const email = q.get("email") ?? "";
    const person = {
      sub: `fake-${email}`,
      email,
      email_verified: q.get("verified") === "1",
      ...(q.get("name") ? { name: q.get("name")! } : {}),
      ...(q.get("hd") ? { hd: q.get("hd")! } : {}),
    };
    back.searchParams.set("code", fakeGoogleCode(q, person));
  }
  return new Response(null, {
    status: 303,
    headers: { Location: back.href, "Cache-Control": "no-store" },
  });
});

/** Dev only: where the fake Google provider sends the browser instead of accounts.google.com. */
export async function GET(req: Request): Promise<Response> {
  await connection();
  requireDevRoute();
  return handle(req);
}
