import { beforeEach, describe, expect, test } from 'vitest';
import { certsResponse, makeKey, sign } from '../test/accessJwt';
import { type FetchLike, resetJwksCache, verifyAccessJwt } from './access';

const TEAM = 'example.cloudflareaccess.com';
const AUD = 'test-aud-tag';
const NOW = 1_800_000_000;
const config = { teamDomain: TEAM, aud: AUD };

const goodClaims = {
  aud: [AUD],
  iss: `https://${TEAM}`,
  exp: NOW + 600,
  nbf: NOW - 10,
  email: 'owner@example.com',
};

const certsFetch =
  (keys: () => JsonWebKey[], calls: string[] = []): FetchLike =>
  (url) => {
    calls.push(url);
    return Promise.resolve(certsResponse(keys()));
  };

describe('verifyAccessJwt', () => {
  beforeEach(() => {
    resetJwksCache();
  });

  test('正しいトークンならクレームを返し、チームドメインの certs を読む', async () => {
    const key = await makeKey('k1');
    const calls: string[] = [];

    const claims = await verifyAccessJwt(
      await sign(key, goodClaims),
      config,
      certsFetch(() => [key.jwk], calls),
      NOW,
    );

    expect(claims.email).toBe('owner@example.com');
    expect(calls).toEqual([`https://${TEAM}/cdn-cgi/access/certs`]);
  });

  test('aud が文字列でも受け付ける', async () => {
    const key = await makeKey('k1');

    await expect(
      verifyAccessJwt(
        await sign(key, { ...goodClaims, aud: AUD }),
        config,
        certsFetch(() => [key.jwk]),
        NOW,
      ),
    ).resolves.toBeDefined();
  });

  test.each([
    ['aud が違う', { aud: ['someone-else'] }],
    ['iss が違う', { iss: 'https://evil.cloudflareaccess.com' }],
    ['期限切れ', { exp: NOW - 3600 }],
    ['exp がない', { exp: undefined }],
    ['まだ有効でない', { nbf: NOW + 3600 }],
  ])('%s なら拒否する', async (_label, override) => {
    const key = await makeKey('k1');

    await expect(
      verifyAccessJwt(
        await sign(key, { ...goodClaims, ...override }),
        config,
        certsFetch(() => [key.jwk]),
        NOW,
      ),
    ).rejects.toThrow();
  });

  test('RS256 以外は拒否する', async () => {
    const key = await makeKey('k1');

    await expect(
      verifyAccessJwt(
        await sign(key, goodClaims, { alg: 'HS256' }),
        config,
        certsFetch(() => [key.jwk]),
        NOW,
      ),
    ).rejects.toThrow('unexpected alg');
  });

  test('別の鍵で署名されたトークンは拒否する', async () => {
    const key = await makeKey('k1');
    const other = await makeKey('k1');

    await expect(
      verifyAccessJwt(
        await sign(other, goodClaims),
        config,
        certsFetch(() => [key.jwk]),
        NOW,
      ),
    ).rejects.toThrow('bad signature');
  });

  test.each(['not-a-jwt', 'a.b', 'a.b.c.d'])(
    '形式が不正なトークン（%s）は拒否する',
    async (token) => {
      await expect(
        verifyAccessJwt(
          token,
          config,
          certsFetch(() => []),
          NOW,
        ),
      ).rejects.toThrow();
    },
  );

  test('certs を取得できなければ拒否する', async () => {
    const key = await makeKey('k1');

    await expect(
      verifyAccessJwt(
        await sign(key, goodClaims),
        config,
        () => Promise.resolve(new Response('', { status: 503 })),
        NOW,
      ),
    ).rejects.toThrow('failed to fetch Access certs');
  });

  test('知らない kid なら certs を 1 回だけ取り直す（鍵のローテーション）', async () => {
    const oldKey = await makeKey('old');
    const newKey = await makeKey('new');
    let served = [oldKey.jwk];
    const calls: string[] = [];
    const fetchFn = certsFetch(() => served, calls);

    await verifyAccessJwt(await sign(oldKey, goodClaims), config, fetchFn, NOW);
    // キャッシュが効いているので取り直さない
    await verifyAccessJwt(await sign(oldKey, goodClaims), config, fetchFn, NOW);
    expect(calls).toHaveLength(1);

    served = [newKey.jwk];
    await verifyAccessJwt(await sign(newKey, goodClaims), config, fetchFn, NOW);
    expect(calls).toHaveLength(2);

    await expect(
      verifyAccessJwt(
        await sign(newKey, goodClaims, { kid: 'ghost' }),
        config,
        fetchFn,
        NOW,
      ),
    ).rejects.toThrow('unknown kid');
  });
});
