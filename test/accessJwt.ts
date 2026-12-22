/**
 * テスト用: Cloudflare Access の JWT を作る。鍵はテストのたびに作り直す。
 */

const encoder = new TextEncoder();

const base64Url = (data: Uint8Array | string): string => {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

export interface TestKey {
  kid: string;
  privateKey: CryptoKey;
  jwk: JsonWebKey & { kid: string };
}

export const makeKey = async (kid: string): Promise<TestKey> => {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const jwk = {
    ...(await crypto.subtle.exportKey('jwk', pair.publicKey)),
    kid,
  };
  return { kid, privateKey: pair.privateKey, jwk };
};

export const sign = async (
  key: TestKey,
  claims: Record<string, unknown>,
  { alg = 'RS256', kid = key.kid }: { alg?: string; kid?: string } = {},
): Promise<string> => {
  const header = base64Url(JSON.stringify({ alg, kid, typ: 'JWT' }));
  const payload = base64Url(JSON.stringify(claims));
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      key.privateKey,
      encoder.encode(`${header}.${payload}`),
    ),
  );
  return `${header}.${payload}.${base64Url(signature)}`;
};

export const certsResponse = (keys: JsonWebKey[]): Response =>
  Response.json({ keys });
