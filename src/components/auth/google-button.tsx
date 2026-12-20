import { LOGIN_COPY } from "./login-copy";

/**
 * "Continue with Google" as Google's branding guidelines draw it (white, a 1px #747775 edge,
 * #1F1F1F text, the standard colour G at 20px, served from our own `public/auth/`), then a plain
 * "or" before the email form. A link, never a form: the store's CSP `form-action 'self'` also
 * governs a form's redirects, and this one ends at Google. `next` is checked again on the server.
 */
export function GoogleButton({ next }: { next: string }) {
  const href = `/api/auth/google/start${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`;
  return (
    <>
      <a className="google-btn" href={href}>
        {/* eslint-disable-next-line @next/next/no-img-element -- Google's G, a static SVG at its fixed size */}
        <img src="/auth/google-g.svg" alt="" width={20} height={20} />
        <span>{LOGIN_COPY.google}</span>
      </a>
      <p className="auth-or">{LOGIN_COPY.or}</p>
    </>
  );
}
