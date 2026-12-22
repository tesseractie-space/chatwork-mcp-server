/**
 * Cloudflare Access の JWT（`Cf-Access-Jwt-Assertion`）を検証する。
 *
 * Access を通ったリクエストには、Access が署名した JWT が付く。Worker はこの JWT で
 * 「Access を通ってきたこと」を確かめてから処理する。route の設定ミスなど、Access を
 * 通らない経路から届いたリクエストを拒否するため。
 *
 * tesseractie の各 MCP Worker（n8n-mcp など）の src/access.ts と同じ実装。
 * 参考: https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 */

export interface AccessConfig {
  /** Zero Trust のチームドメイン（例: `example.cloudflareaccess.com`） */
  teamDomain: string;
  /** Access アプリケーションの AUD タグ */
  aud: string;
}

export interface AccessClaims {
  aud: string | string[];
  iss: string;
  exp: number;
  nbf?: number;
  iat?: number;
  sub?: string;
  email?: string;
  [key: string]: unknown;
}

interface Jwk extends JsonWebKey {
  kid?: string;
}

export type FetchLike = (input: string) => Promise<Response>;

const CLOCK_SKEW_SECONDS = 60;
const JWKS_TTL_MS = 60 * 60 * 1000;

let jwksCache:
  { url: string; keys: Map<string, CryptoKey>; fetchedAt: number } | undefined;

/** テスト用: JWKS のキャッシュを捨てる */
export const resetJwksCache = (): void => {
  jwksCache = undefined;
};

const base64UrlToBytes = (input: string): Uint8Array<ArrayBuffer> => {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const decodeJsonPart = (part: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(base64UrlToBytes(part))) as Record<
    string,
    unknown
  >;

const loadKeys = async (
  certsUrl: string,
  fetchFn: FetchLike,
  forceRefresh: boolean,
): Promise<Map<string, CryptoKey>> => {
  if (
    !forceRefresh &&
    jwksCache !== undefined &&
    jwksCache.url === certsUrl &&
    Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS
  ) {
    return jwksCache.keys;
  }

  const res = await fetchFn(certsUrl);
  if (!res.ok) {
    throw new Error(`failed to fetch Access certs: ${res.status}`);
  }
  const body = (await res.json()) as { keys?: Jwk[] };

  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (jwk.kid === undefined || jwk.kty !== 'RSA') {
      continue;
    }
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    keys.set(jwk.kid, key);
  }
  jwksCache = { url: certsUrl, keys, fetchedAt: Date.now() };
  return keys;
};

/**
 * JWT を検証し、正しければクレームを返す。正しくなければ例外を投げる。
 * 署名（RS256）・aud・iss・exp・nbf を確かめる。
 */
export const verifyAccessJwt = async (
  token: string,
  config: AccessConfig,
  fetchFn: FetchLike = (url) => fetch(url),
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<AccessClaims> => {
  const [headerPart, payloadPart, signaturePart, ...rest] = token.split('.');
  if (
    headerPart === undefined ||
    payloadPart === undefined ||
    signaturePart === undefined ||
    rest.length > 0
  ) {
    throw new Error('malformed token');
  }

  const header = decodeJsonPart(headerPart);
  if (header['alg'] !== 'RS256') {
    throw new Error('unexpected alg');
  }
  const kid = header['kid'];
  if (typeof kid !== 'string') {
    throw new Error('missing kid');
  }

  const issuer = `https://${config.teamDomain}`;
  const certsUrl = `${issuer}/cdn-cgi/access/certs`;
  let key = (await loadKeys(certsUrl, fetchFn, false)).get(kid);
  if (key === undefined) {
    // 鍵のローテーション直後に備えて 1 回だけ取り直す
    key = (await loadKeys(certsUrl, fetchFn, true)).get(kid);
  }
  if (key === undefined) {
    throw new Error('unknown kid');
  }

  const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    base64UrlToBytes(signaturePart),
    signed,
  );
  if (!valid) {
    throw new Error('bad signature');
  }

  const claims = decodeJsonPart(payloadPart) as AccessClaims;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(config.aud)) {
    throw new Error('aud mismatch');
  }
  if (claims.iss !== issuer) {
    throw new Error('iss mismatch');
  }
  if (
    typeof claims.exp !== 'number' ||
    claims.exp + CLOCK_SKEW_SECONDS < nowSeconds
  ) {
    throw new Error('expired');
  }
  if (
    typeof claims.nbf === 'number' &&
    claims.nbf - CLOCK_SKEW_SECONDS > nowSeconds
  ) {
    throw new Error('not yet valid');
  }

  return claims;
};
