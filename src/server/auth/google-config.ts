import { getEnv } from "../env.ts";
import { isMockForbidden } from "../providers/guard.ts";

/**
 * Whether "Continue with Google" is offered: both Google values are set, or a dev or test run asked
 * for the fake (`GOOGLE_SIGN_IN_FAKE=1`, ignored wherever mocks are forbidden), and `APP_URL` is
 * set, since the address Google returns to is built from it. The routes answer 404 without it and
 * the pages get it as a prop. It never throws: a bad variable must not take down every page.
 */
export function googleSignInOffered(): boolean {
  try {
    const env = getEnv();
    if (!env.APP_URL) return false;
    if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) return true;
    return env.GOOGLE_SIGN_IN_FAKE === "1" && !isMockForbidden();
  } catch {
    return false;
  }
}
