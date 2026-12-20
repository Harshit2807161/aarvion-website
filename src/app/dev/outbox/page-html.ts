import type { OutboxMessage } from "@/server/providers/outbox";

/** A login code is good for 5 minutes (src/server/auth/otp.ts). */
const CODE_MS = 5 * 60 * 1000;

const esc = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

type Shown = Pick<OutboxMessage, "channel" | "createdAt" | "payload">;

/** The login code in a message, or null for every other message. */
function codeOf({ payload }: Shown): string | null {
  const vars = payload.vars as Record<string, unknown> | undefined;
  if (payload.templateId === "otp" && typeof vars?.code === "string") return vars.code;
  if (!/\bcode\b/i.test(String(payload.subject ?? ""))) return null;
  return /\b\d{6}\b/.exec(String(payload.text ?? ""))?.[0] ?? null;
}

const wordsOf = ({ payload }: Shown): string =>
  typeof payload.text === "string" ? payload.text : JSON.stringify(payload.vars ?? {});

const TIME = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

const CSS = `body{margin:0;background:#f6f8f6;color:#14201a;font:16px/1.5 system-ui,sans-serif}
main{max-width:640px;margin:0 auto;padding:32px 20px}h1{font-size:24px;margin:0 0 4px}p{margin:0}
.muted{color:#55635b;font-size:14px}form{display:flex;gap:8px;margin:20px 0}
input{flex:1;min-width:0;font:inherit;padding:10px 12px;border:1px solid #87938c;border-radius:8px}
button,.again{font:600 15px system-ui,sans-serif;padding:10px 16px;border:0;border-radius:8px;background:#1f3d2b;color:#fff;text-decoration:none}
.card{background:#fff;border:1px solid #d8dfda;border-radius:12px;padding:16px 20px;margin:12px 0;overflow-wrap:anywhere;white-space:pre-line}
.now{border:2px solid #1f3d2b}.code{font:700 44px/1.2 ui-monospace,monospace;letter-spacing:.12em;margin:4px 0;user-select:all}
h2{font-size:16px;margin:28px 0 0}`;

/**
 * The test inbox as a page a person can read: the newest login code large, the rest below it, newest
 * first. Message HTML is never rendered, only its text, escaped. No script: "Refresh" is a link.
 */
export function outboxPage(to: string | null, messages: readonly Shown[], now: Date): string {
  const rows = [...messages].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const latest = rows.find((m) => codeOf(m));
  const live = latest && now.getTime() - latest.createdAt.getTime() < CODE_MS ? latest : null;
  const when = (m: Shown) => `${TIME.format(m.createdAt)} IST`;
  const top = live
    ? `<div class="card now"><p>Your login code</p><p class="code">${esc(codeOf(live)!)}</p><p class="muted">Sent ${when(live)}. It works once, for 5 minutes.</p></div>`
    : latest
      ? `<div class="card"><p>The last code has expired. Ask for a new one on the sign-in page, then refresh.</p></div>`
      : `<div class="card"><p>No login code yet. Ask for one on the sign-in page, then refresh.</p></div>`;
  const rest = rows
    .filter((m) => m !== live)
    .map((m) => {
      const what = codeOf(m)
        ? "Older login code, no longer works"
        : String(m.payload.subject ?? m.payload.templateId ?? "Message");
      const body = codeOf(m) ? "" : `\n${esc(wordsOf(m))}`;
      return `<div class="card"><strong>${esc(what)}</strong> <span class="muted">${m.channel === "sms" ? "SMS" : "Email"}, ${when(m)}</span>${body}</div>`;
    })
    .join("");
  const inbox = to
    ? `<p class="muted">Messages to ${esc(to)}</p>${top}<p><a class="again" href="?to=${encodeURIComponent(to)}">Refresh</a></p>${rest && `<h2>Earlier messages</h2>${rest}`}`
    : `<p class="muted">Type the email address or mobile number you are signing in with.</p>`;
  return `<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Test inbox</title><style>${CSS}</style></head><body><main><h1>Test inbox</h1><p class="muted">For testing only. On the live site, codes arrive by real email or SMS.</p><form><input name="to" aria-label="Email address or mobile number" placeholder="Email address or mobile number" value="${esc(to ?? "")}"><button>Show messages</button></form>${inbox}</main></body></html>`;
}
