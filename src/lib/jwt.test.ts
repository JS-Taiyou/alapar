import { assertEquals } from "@test/compat";
import { beforeEach, describe, it } from "@test/compat";
import { clearJwksCache, verifySupabaseJwt } from "./jwt";

const SUPABASE_URL = "https://example.supabase.co";
const ISSUER = `${SUPABASE_URL}/auth/v1`;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jsonBase64Url(obj: unknown): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
}

async function generateEs256Fixture(kid = "kid-1") {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const publicJwk = {
    ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
    alg: "ES256",
    kid,
    use: "sig",
  };
  return { pair, publicJwk };
}

async function signEs256Jwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const input = `${jsonBase64Url(header)}.${jsonBase64Url(payload)}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      new TextEncoder().encode(input),
    ),
  );
  return `${input}.${toBase64Url(sig)}`;
}

beforeEach(() => {
  clearJwksCache();
});

describe("verifySupabaseJwt", () => {
  it("verifies a valid ES256 token locally, preserves UTF-8 names, and caches JWKS", async () => {
    const { pair, publicJwk } = await generateEs256Fixture();
    let jwksFetches = 0;
    const fetchImpl: typeof fetch = async () => {
      jwksFetches++;
      return Response.json({ keys: [publicJwk] });
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const token = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1", typ: "JWT" },
      {
        sub: "user-123",
        email: "jorge@example.com",
        iss: ISSUER,
        aud: "authenticated",
        exp: nowSec + 3600,
        user_metadata: { name: "Jorge Solís" },
      },
    );

    const first = await verifySupabaseJwt(token, SUPABASE_URL, { fetchImpl });
    const second = await verifySupabaseJwt(token, SUPABASE_URL, { fetchImpl });

    assertEquals(first, {
      status: "valid",
      user: { id: "user-123", email: "jorge@example.com", name: "Jorge Solís" },
    });
    assertEquals(second.status, "valid");
    assertEquals(jwksFetches, 1);
  });

  it("reports expired without fetching JWKS", async () => {
    const { pair } = await generateEs256Fixture();
    let jwksFetches = 0;
    const fetchImpl: typeof fetch = async () => {
      jwksFetches++;
      return Response.json({ keys: [] });
    };

    const token = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1", typ: "JWT" },
      {
        sub: "user-123",
        iss: ISSUER,
        aud: "authenticated",
        exp: Math.floor(Date.now() / 1000) - 10,
      },
    );

    const res = await verifySupabaseJwt(token, SUPABASE_URL, { fetchImpl });
    assertEquals(res.status, "expired");
    assertEquals(jwksFetches, 0);
  });

  it("rejects tampered payloads as invalid (never fallback)", async () => {
    const { pair, publicJwk } = await generateEs256Fixture();
    const fetchImpl: typeof fetch = async () => Response.json({ keys: [publicJwk] });

    const token = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1", typ: "JWT" },
      {
        sub: "user-123",
        iss: ISSUER,
        aud: "authenticated",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    );

    const [h, , s] = token.split(".");
    const forgedPayload = jsonBase64Url({
      sub: "admin-999",
      iss: ISSUER,
      aud: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const res = await verifySupabaseJwt(`${h}.${forgedPayload}.${s}`, SUPABASE_URL, { fetchImpl });
    assertEquals(res.status, "invalid");
  });

  it("rejects wrong issuer or audience", async () => {
    const { pair, publicJwk } = await generateEs256Fixture();
    const fetchImpl: typeof fetch = async () => Response.json({ keys: [publicJwk] });

    const wrongIss = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1" },
      {
        sub: "user-123",
        iss: "https://other.supabase.co/auth/v1",
        aud: "authenticated",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    );
    assertEquals(
      (await verifySupabaseJwt(wrongIss, SUPABASE_URL, { fetchImpl })).status,
      "invalid",
    );
  });

  it("returns fallback for HS256 tokens or JWKS fetch failure", async () => {
    const hsToken = `${jsonBase64Url({ alg: "HS256", typ: "JWT" })}.${jsonBase64Url({
      sub: "u1",
      iss: ISSUER,
      aud: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}.sig`;
    assertEquals((await verifySupabaseJwt(hsToken, SUPABASE_URL)).status, "fallback");

    const { pair } = await generateEs256Fixture();
    const esToken = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1" },
      {
        sub: "u1",
        iss: ISSUER,
        aud: "authenticated",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    );
    const failingFetch: typeof fetch = async () => new Response("err", { status: 500 });
    assertEquals(
      (await verifySupabaseJwt(esToken, SUPABASE_URL, { fetchImpl: failingFetch })).status,
      "fallback",
    );
  });

  it("refreshes JWKS once on unknown kid (key rotation)", async () => {
    const firstKey = await generateEs256Fixture("kid-old");
    const secondKey = await generateEs256Fixture("kid-new");
    let fetchCount = 0;
    const fetchImpl: typeof fetch = async () => {
      fetchCount++;
      return Response.json({
        keys: fetchCount === 1 ? [firstKey.publicJwk] : [secondKey.publicJwk],
      });
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const oldToken = await signEs256Jwt(
      firstKey.pair.privateKey,
      { alg: "ES256", kid: "kid-old" },
      { sub: "u1", iss: ISSUER, aud: "authenticated", exp: nowSec + 3600 },
    );
    assertEquals((await verifySupabaseJwt(oldToken, SUPABASE_URL, { fetchImpl })).status, "valid");

    const newToken = await signEs256Jwt(
      secondKey.pair.privateKey,
      { alg: "ES256", kid: "kid-new" },
      { sub: "u1", iss: ISSUER, aud: "authenticated", exp: nowSec + 3600 },
    );
    assertEquals((await verifySupabaseJwt(newToken, SUPABASE_URL, { fetchImpl })).status, "valid");
    assertEquals(fetchCount, 2);
  });
});

// The aud gate is the only thing standing between a correctly signed token
// minted for a DIFFERENT audience and a session here, so every branch of
// hasAuthenticatedAudience is pinned: only the literal "authenticated", or
// an array containing it, may pass.
describe("audience (aud) claim enforcement", () => {
  it("rejects a correctly signed token minted for another audience", async () => {
    const { pair, publicJwk } = await generateEs256Fixture();
    const fetchImpl: typeof fetch = async () => Response.json({ keys: [publicJwk] });

    const token = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1", typ: "JWT" },
      {
        sub: "user-123",
        iss: ISSUER,
        aud: "other-app",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    );

    assertEquals((await verifySupabaseJwt(token, SUPABASE_URL, { fetchImpl })).status, "invalid");
  });

  it("rejects a token with no aud claim", async () => {
    const { pair, publicJwk } = await generateEs256Fixture();
    const fetchImpl: typeof fetch = async () => Response.json({ keys: [publicJwk] });

    const token = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1", typ: "JWT" },
      {
        sub: "user-123",
        iss: ISSUER,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    );

    assertEquals((await verifySupabaseJwt(token, SUPABASE_URL, { fetchImpl })).status, "invalid");
  });

  it("accepts an aud array containing authenticated", async () => {
    const { pair, publicJwk } = await generateEs256Fixture();
    const fetchImpl: typeof fetch = async () => Response.json({ keys: [publicJwk] });

    const token = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1", typ: "JWT" },
      {
        sub: "user-123",
        iss: ISSUER,
        aud: ["authenticated", "other"],
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    );

    const res = await verifySupabaseJwt(token, SUPABASE_URL, { fetchImpl });
    assertEquals(res.status, "valid");
    if (res.status === "valid") assertEquals(res.user.id, "user-123");
  });

  it("rejects an aud array without authenticated", async () => {
    const { pair, publicJwk } = await generateEs256Fixture();
    const fetchImpl: typeof fetch = async () => Response.json({ keys: [publicJwk] });

    const token = await signEs256Jwt(
      pair.privateKey,
      { alg: "ES256", kid: "kid-1", typ: "JWT" },
      {
        sub: "user-123",
        iss: ISSUER,
        aud: ["other", "another"],
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    );

    assertEquals((await verifySupabaseJwt(token, SUPABASE_URL, { fetchImpl })).status, "invalid");
  });
});
