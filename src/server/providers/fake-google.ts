import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { requireEnv } from "../env.ts";
import { GOOGLE_ISSUER, identityFromClaims } from "./google-identity.ts";
import { isMockForbidden } from "./guard.ts";
import { ProviderError } from "./provider-error.ts";
import type { GoogleProvider } from "./types.ts";

/** Who the fake Google says signed in: the ID token claims a test or `/dev/google` chooses. */
export type FakeGooglePerson = {
  sub: string;
  email?: string;
  email_verified?: unknown;
  hd?: string;
  name?: string;
  aud?: string;
  nonce?: string;
};

export const FAKE_GOOGLE_CLIENT_ID = "fake-google-client";

function assertAllowed(): void {
  if (isMockForbidden()) throw new Error("The fake Google sign-in is not available in production");
}

const sign = (body: string) =>
  createHmac("sha256", requireEnv("OTP_PEPPER")).update(`fake-google:${body}`).digest();

/**
 * Dev and test only: the authorization code Google would send back for `person`. It carries what a
 * real one is bound to (the PKCE challenge, the nonce, the redirect URI), signed, so the fake's
 * exchange refuses what Google's would.
 */
export function fakeGoogleCode(request: URLSearchParams, person: FakeGooglePerson): string {
  assertAllowed();
  const body = Buffer.from(
    JSON.stringify({
      challenge: request.get("code_challenge"),
      redirectUri: request.get("redirect_uri"),
      claims: { nonce: request.get("nonce"), ...person },
    }),
  ).toString("base64url");
  return `${body}.${sign(body).toString("base64url")}`;
}

export function createFakeGoogle(): GoogleProvider {
  assertAllowed();
  return {
    kind: "fake",
    authorizationUrl({ state, nonce, codeChallenge, redirectUri }) {
      const url = new URL("/dev/google", redirectUri);
      url.search = new URLSearchParams({
        state,
        nonce,
        code_challenge: codeChallenge,
        redirect_uri: redirectUri,
      }).toString();
      return url.href;
    },
    async exchange({ code, codeVerifier, nonce, redirectUri, now }) {
      assertAllowed();
      const [body = "", mac = ""] = code.split(".");
      const [expected, given] = [sign(body), Buffer.from(mac, "base64url")];
      const refused = () => new ProviderError("permanent", 400, "invalid_grant");
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw refused();
      const grant = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
        challenge: string;
        redirectUri: string;
        claims: object;
      };
      const challenge = createHash("sha256").update(codeVerifier).digest("base64url");
      if (grant.challenge !== challenge || grant.redirectUri !== redirectUri) throw refused();
      const iat = Math.floor(now.getTime() / 1000);
      return identityFromClaims(
        { iss: GOOGLE_ISSUER, aud: FAKE_GOOGLE_CLIENT_ID, iat, exp: iat + 3600, ...grant.claims },
        { clientId: FAKE_GOOGLE_CLIENT_ID, nonce, now },
      );
    },
  };
}
