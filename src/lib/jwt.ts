/**
 * Local Supabase access-token verification using Web Crypto + cached JWKS.
 *
 * Calling `supabase.auth.getUser(accessToken)` on every request adds a full
 * network round trip to GoTrue (~60–100 ms from Cloudflare DFW to us-east-1).
 * Supabase signs access tokens with asymmetric keys published at
 * `${SUPABASE_URL}/auth/v1/.well-known/jwks.json` (ES256 in production).
 * Verifying the signature and standard claims locally takes <1 ms per request.
 *
 * Security boundaries:
 * - Only ES256 and RS256 are verified locally; HS256 or unknown algorithms
 *   return `{ status: "fallback" }` so the caller can defer to GoTrue.
 * - A bad signature, wrong issuer/audience, or missing `sub` returns
 *   `{ status: "invalid" }` and is NEVER treated as a fallback.
 * - An expired token returns `{ status: "expired" }` immediately, skipping a
 *   doomed `getUser()` call and letting the caller go straight to refresh.
 * - Key rotation is handled automatically: an unknown `kid` triggers a single
 *   rate-limited JWKS refresh (at most once per 60 s).
 */

export interface VerifiedJwtUser {
  id: string;
  email: string;
  name?: string;
}

export type JwtVerifyResult =
  | { status: "valid"; user: VerifiedJwtUser }
  | { status: "expired" }
  | { status: "invalid" }
  | { status: "fallback" };

interface JwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface JwtPayload {
  sub?: unknown;
  email?: unknown;
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
  user_metadata?: { name?: unknown };
}

interface CachedJwk {
  kid?: string;
  alg: "ES256" | "RS256";
  key: CryptoKey;
}

interface JwksCacheEntry {
  keys: CachedJwk[];
  fetchedAt: number;
}

const JWKS_TTL_MS = 60 * 60 * 1000;
const FORCE_REFRESH_COOLDOWN_MS = 60 * 1000;
const CLOCK_SKEW_SEC = 30;

const jwksCache = new Map<string, JwksCacheEntry>();
const jwksInFlight = new Map<string, Promise<CachedJwk[] | null>>();
const lastForceRefresh = new Map<string, number>();

export function clearJwksCache(): void {
  jwksCache.clear();
  jwksInFlight.clear();
  lastForceRefresh.clear();
}

function base64UrlToBytes(segment: string): Uint8Array<ArrayBuffer> {
  const padded =
    segment.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (segment.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

function decodeJsonSegment<T>(segment: string): T | null {
  try {
    return JSON.parse(textDecoder.decode(base64UrlToBytes(segment))) as T;
  } catch {
    return null;
  }
}

async function importJwkKey(
  jwk: JsonWebKey & { alg?: string; kid?: string },
): Promise<CachedJwk | null> {
  try {
    if (jwk.kty === "EC" && jwk.crv === "P-256") {
      const key = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
      return { kid: jwk.kid, alg: "ES256", key };
    }
    if (jwk.kty === "RSA") {
      const key = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      return { kid: jwk.kid, alg: "RS256", key };
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchJwks(jwksUrl: string, fetchImpl: typeof fetch): Promise<CachedJwk[] | null> {
  const existing = jwksInFlight.get(jwksUrl);
  if (existing) return existing;

  const promise = (async (): Promise<CachedJwk[] | null> => {
    try {
      const res = await fetchImpl(jwksUrl, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        keys?: Array<JsonWebKey & { alg?: string; kid?: string }>;
      };
      if (!Array.isArray(body.keys)) return null;
      const imported = await Promise.all(body.keys.map(importJwkKey));
      const keys = imported.filter((k): k is CachedJwk => k !== null);
      jwksCache.set(jwksUrl, { keys, fetchedAt: Date.now() });
      return keys;
    } catch {
      return null;
    }
  })();

  jwksInFlight.set(jwksUrl, promise);
  promise.then(
    () => jwksInFlight.delete(jwksUrl),
    () => jwksInFlight.delete(jwksUrl),
  );
  return promise;
}

async function getJwks(
  jwksUrl: string,
  forceRefresh: boolean,
  fetchImpl: typeof fetch,
): Promise<CachedJwk[] | null> {
  const now = Date.now();
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keys;
  }
  if (forceRefresh) {
    const last = lastForceRefresh.get(jwksUrl) ?? 0;
    if (now - last < FORCE_REFRESH_COOLDOWN_MS) {
      return cached?.keys ?? null;
    }
    lastForceRefresh.set(jwksUrl, now);
  }
  return fetchJwks(jwksUrl, fetchImpl);
}

function hasAuthenticatedAudience(aud: unknown): boolean {
  if (aud === "authenticated") return true;
  if (Array.isArray(aud)) return aud.includes("authenticated");
  return false;
}

function selectCandidateKeys(keys: CachedJwk[], alg: "ES256" | "RS256", kid?: string): CachedJwk[] {
  const byAlg = keys.filter((k) => k.alg === alg);
  if (kid) return byAlg.filter((k) => k.kid === kid);
  return byAlg;
}

async function verifySignature(
  key: CachedJwk,
  signingInput: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  const algorithm =
    key.alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "RSASSA-PKCS1-v1_5" };
  try {
    return await crypto.subtle.verify(algorithm, key.key, signature, signingInput);
  } catch {
    return false;
  }
}

export async function verifySupabaseJwt(
  token: string,
  supabaseUrl: string,
  options?: { nowMs?: number; fetchImpl?: typeof fetch },
): Promise<JwtVerifyResult> {
  if (!supabaseUrl) return { status: "fallback" };

  const parts = token.split(".");
  if (parts.length !== 3) return { status: "invalid" };
  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) return { status: "invalid" };

  const header = decodeJsonSegment<JwtHeader>(headerSeg);
  const payload = decodeJsonSegment<JwtPayload>(payloadSeg);
  if (!header || !payload) return { status: "invalid" };

  if (header.alg !== "ES256" && header.alg !== "RS256") {
    return { status: "fallback" };
  }

  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    return { status: "invalid" };
  }
  if (payload.exp <= nowSec) {
    return { status: "expired" };
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + CLOCK_SKEW_SEC) {
    return { status: "invalid" };
  }

  const baseUrl = supabaseUrl.replace(/\/+$/, "");
  const expectedIssuer = `${baseUrl}/auth/v1`;
  if (payload.iss !== expectedIssuer || !hasAuthenticatedAudience(payload.aud)) {
    return { status: "invalid" };
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    return { status: "invalid" };
  }

  const jwksUrl = `${expectedIssuer}/.well-known/jwks.json`;
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;

  let keys = await getJwks(jwksUrl, false, fetchImpl);
  if (!keys) return { status: "fallback" };

  let candidates = selectCandidateKeys(keys, header.alg, header.kid);
  if (candidates.length === 0 && header.kid) {
    // Unknown kid might mean Supabase rotated keys — refresh JWKS once.
    keys = await getJwks(jwksUrl, true, fetchImpl);
    if (!keys) return { status: "fallback" };
    candidates = selectCandidateKeys(keys, header.alg, header.kid);
  }
  if (candidates.length === 0) {
    // No matching asymmetric key in JWKS — reject as invalid.
    return { status: "invalid" };
  }

  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = base64UrlToBytes(sigSeg);
  } catch {
    return { status: "invalid" };
  }
  const encodedInput = textEncoder.encode(`${headerSeg}.${payloadSeg}`);
  const signingInput = new Uint8Array(new ArrayBuffer(encodedInput.byteLength));
  signingInput.set(encodedInput);

  for (const candidate of candidates) {
    if (await verifySignature(candidate, signingInput, signature)) {
      const name =
        typeof payload.user_metadata?.name === "string" ? payload.user_metadata.name : undefined;
      return {
        status: "valid",
        user: {
          id: payload.sub,
          email: typeof payload.email === "string" ? payload.email : "",
          name,
        },
      };
    }
  }

  return { status: "invalid" };
}
