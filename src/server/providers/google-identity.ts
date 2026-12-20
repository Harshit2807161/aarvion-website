import { createPublicKey, timingSafeEqual, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { ProviderError, classifyHttp, fetchFailure } from "./provider-error.ts";
import type { GoogleIdentity, GoogleProvider } from "./types.ts";

/**
 * Google's OpenID Connect endpoints, from its discovery document
 * (https://accounts.google.com/.well-known/openid-configuration, read 2026-12-19). Fixed here so a
 * sign-in needs no extra request and nothing fetched at run time can move them.
 */
export const GOOGLE_ISSUER = "https://accounts.google.com";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";

const TIMEOUT_MS = 8_000;
const CLOCK_SKEW_SEC = 60;
/** A token is used seconds after it is made; an older `iat` is a replay. */
const MAX_TOKEN_AGE_SEC = 600;
const DEFAULT_KEYS_MS = 300_000;
const MAX_KEYS_MS = 86_400_000;
/** An unknown key id refetches the keys, but at most this often. */
const KEYS_REFETCH_MS = 60_000;

/** A refused ID token. `reason` is a fixed word, never anything from the token. */
export class IdTokenError extends Error {
  override name = "IdTokenError";
  constructor(reason: string) {
    super(reason);
  }
}

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  azp: z.string().optional(),
  sub: z.string().min(1).max(255),
  exp: z.number(),
  iat: z.number(),
  nonce: z.string(),
  email: z.string().max(320).optional(),
  email_verified: z.unknown().optional(),
  hd: z.string().max(255).optional(),
  name: z.string().optional(),
});

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Checks every claim of an ID token whose signature is already proven; shared with the fake. */
export function identityFromClaims(
  raw: unknown,
  i: { clientId: string; nonce: string; now: Date },
): GoogleIdentity {
  const parsed = claimsSchema.safeParse(raw);
  if (!parsed.success) throw new IdTokenError("claims");
  const c = parsed.data;
  const now = i.now.getTime() / 1000;
  // Google documents both spellings of its issuer.
  if (c.iss !== GOOGLE_ISSUER && c.iss !== "accounts.google.com") throw new IdTokenError("iss");
  if (c.aud !== i.clientId) throw new IdTokenError("aud");
  if (c.azp !== undefined && c.azp !== i.clientId) throw new IdTokenError("azp");
  if (c.exp <= now - CLOCK_SKEW_SEC) throw new IdTokenError("exp");
  if (c.iat > now + CLOCK_SKEW_SEC || c.iat < now - MAX_TOKEN_AGE_SEC - CLOCK_SKEW_SEC) {
    throw new IdTokenError("iat");
  }
  if (!same(c.nonce, i.nonce)) throw new IdTokenError("nonce");
  return {
    sub: c.sub,
    email: c.email ?? null,
    // Only the boolean counts: anything else is unverified.
    emailVerified: c.email_verified === true,
    hostedDomain: c.hd ?? null,
    name: c.name ?? null,
  };
}

const headerSchema = z.object({ alg: z.literal("RS256"), kid: z.string().min(1).max(200) });

function part(segment: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new IdTokenError("malformed");
  }
}

/** Verifies an ID token: RS256 only, signed by one of Google's published keys, then its claims. */
export async function verifyIdToken(
  token: string,
  i: {
    clientId: string;
    nonce: string;
    now: Date;
    keyFor: (kid: string, now: Date) => Promise<KeyObject | null>;
  },
): Promise<GoogleIdentity> {
  const segments = token.split(".");
  if (token.length > 16_384 || segments.length !== 3) throw new IdTokenError("malformed");
  const [head, body, signature] = segments as [string, string, string];
  const header = headerSchema.safeParse(part(head));
  if (!header.success) throw new IdTokenError("header");
  const key = await i.keyFor(header.data.kid, i.now);
  if (!key) throw new IdTokenError("unknown_key");
  const signed = Buffer.from(`${head}.${body}`);
  if (!verify("RSA-SHA256", signed, key, Buffer.from(signature, "base64url"))) {
    throw new IdTokenError("signature");
  }
  return identityFromClaims(part(body), i);
}

const jwksSchema = z.object({
  keys: z.array(
    z.object({
      kid: z.string(),
      kty: z.literal("RSA"),
      use: z.literal("sig").optional(),
      alg: z.literal("RS256").optional(),
      n: z.string(),
      e: z.string(),
    }),
  ),
});
const tokenSchema = z.object({ id_token: z.string().min(1) });

/**
 * Google over plain `fetch` (no SDK), each request with a timeout. Every failure is a
 * `ProviderError` or an `IdTokenError` with a fixed word: never a body, code or token. The access
 * token in Google's answer is never read, and nothing from the answer is stored or logged.
 */
export function createGoogle(cfg: {
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}): GoogleProvider {
  const { clientId, clientSecret } = cfg;

  async function call(url: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await (cfg.fetchImpl ?? fetch)(url, {
        ...init,
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw fetchFailure(e);
    }
    if (res.ok) return res;
    await res.body?.cancel().catch(() => {});
    throw new ProviderError(classifyHttp(res.status), res.status);
  }
  async function json<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
    let body: unknown;
    try {
      body = await res.json();
    } catch (e) {
      // A timeout can also land while the body is read.
      throw fetchFailure(e);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new ProviderError("permanent", res.status, "unexpected_answer");
    return parsed.data;
  }

  let keys: { byId: Map<string, KeyObject>; fetchedAt: number; expiresAt: number } | undefined;
  async function keyFor(kid: string, now: Date): Promise<KeyObject | null> {
    const t = now.getTime();
    const known = keys && t < keys.expiresAt ? keys.byId.get(kid) : undefined;
    if (known) return known;
    if (keys && t < keys.expiresAt && t - keys.fetchedAt < KEYS_REFETCH_MS) return null;
    const res = await call(KEYS_URL, { headers: { accept: "application/json" } });
    const maxAge = /max-age=(\d{1,9})/.exec(res.headers.get("cache-control") ?? "")?.[1];
    const ms = maxAge === undefined ? DEFAULT_KEYS_MS : Number(maxAge) * 1000;
    const set = await json(res, jwksSchema);
    const byId = new Map(
      set.keys.map(({ kid: id, kty, n, e }) => [
        id,
        createPublicKey({ key: { kty, n, e }, format: "jwk" }),
      ]),
    );
    keys = { byId, fetchedAt: t, expiresAt: t + Math.min(ms, MAX_KEYS_MS) };
    return byId.get(kid) ?? null;
  }

  return {
    kind: "google",
    authorizationUrl({ state, nonce, codeChallenge, redirectUri }) {
      const url = new URL(AUTH_URL);
      url.search = new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        scope: "openid email profile",
        redirect_uri: redirectUri,
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        // Shared family devices: always let the person choose the account.
        prompt: "select_account",
      }).toString();
      return url.href;
    },
    async exchange({ code, codeVerifier, nonce, redirectUri, now }) {
      const res = await call(TOKEN_URL, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }).toString(),
      });
      const { id_token } = await json(res, tokenSchema);
      return verifyIdToken(id_token, { clientId, nonce, now, keyFor });
    },
  };
}
