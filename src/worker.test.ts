import { readFileSync } from 'node:fs';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { READ_ONLY_TOOL_NAMES } from './server';
import worker, { type Env } from './worker';

const PATH_SECRET = 'test-path-secret-0123456789abcdefghijklmnop';
const BASE = 'https://chatwork-mcp.example.workers.dev';
const MCP_URL = `${BASE}/mcp/${PATH_SECRET}`;

const baseEnv: Env = {
  CHATWORK_API_TOKEN: 'token-from-secret',
  MCP_PATH_SECRET: PATH_SECRET,
};

/** ステートレス運用なので initialize を挟まず単発で投げる（http.test.ts と同じ） */
const postJsonRpc = (
  url: string,
  env: Env,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  worker.fetch(
    new Request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    env,
  );

const toolsList = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const getMeCall = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'get_me', arguments: {} },
};

/** MCP クライアントを worker.fetch に直結する。呼び出し側は必ず close すること */
const connect = async (env: Env) => {
  const client = new Client({ name: 'worker-test', version: '0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: (input, init) => worker.fetch(new Request(input, init), env),
    }),
  );
  return client;
};

describe('worker.ts', () => {
  let chatworkApi: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // Workers では使わない env のトークンにフォールバックしていないことも確かめる
    vi.stubEnv('CHATWORK_API_TOKEN', 'token-from-process-env');
    chatworkApi = vi.fn(() =>
      Promise.resolve(new Response('{"account_id":1}', { status: 200 })),
    );
    vi.stubGlobal('fetch', chatworkApi);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe('ルーティング', () => {
    test.each([
      '/',
      '/mcp',
      '/mcp/',
      `/mcp/${PATH_SECRET}/`,
      `/mcp/${PATH_SECRET}x`,
      `/mcp/${PATH_SECRET.slice(0, -1)}`,
      `/MCP/${PATH_SECRET}`,
      `/${PATH_SECRET}`,
      `/mcp/${PATH_SECRET}/mcp`,
    ])('秘密パス以外（%s）は 404', async (path) => {
      const response = await postJsonRpc(`${BASE}${path}`, baseEnv, toolsList);

      expect(response.status).toBe(404);
      expect(await response.text()).toBe('');
      expect(chatworkApi).not.toHaveBeenCalled();
    });

    test('GET でも秘密パス以外は 404', async () => {
      const response = await worker.fetch(new Request(`${BASE}/`), baseEnv);

      expect(response.status).toBe(404);
    });

    test('秘密パスなら 200', async () => {
      const response = await postJsonRpc(MCP_URL, baseEnv, toolsList);

      expect(response.status).toBe(200);
    });

    test('クエリ文字列は照合に影響しない', async () => {
      const response = await postJsonRpc(`${MCP_URL}?a=1`, baseEnv, toolsList);

      expect(response.status).toBe(200);
    });

    test('secret の末尾の改行は無視する', async () => {
      const response = await postJsonRpc(
        MCP_URL,
        { ...baseEnv, MCP_PATH_SECRET: `${PATH_SECRET}\n` },
        toolsList,
      );

      expect(response.status).toBe(200);
    });
  });

  describe('MCP_PATH_SECRET の検証', () => {
    test.each([
      ['未設定', undefined],
      ['空', ''],
      ['32 文字未満', 'a'.repeat(31)],
      ['URL で安全でない文字を含む', `${'a'.repeat(32)}/b`],
    ])('%s ならすべて 404', async (_label, secret) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const env: Env = { CHATWORK_API_TOKEN: 'token-from-secret' };
      if (secret !== undefined) {
        env.MCP_PATH_SECRET = secret;
      }

      const response = await postJsonRpc(
        `${BASE}/mcp/${secret ?? ''}`,
        env,
        toolsList,
      );

      expect(response.status).toBe(404);
    });
  });

  describe('Chatwork のトークン', () => {
    test('secret のトークンを使い、Authorization ヘッダは使わない', async () => {
      const response = await postJsonRpc(
        MCP_URL,
        { ...baseEnv, CHATWORK_API_TOKEN: 'token-from-secret\n' },
        getMeCall,
        { Authorization: 'Bearer token-from-header' },
      );

      expect(response.status).toBe(200);
      expect(chatworkApi).toHaveBeenCalledTimes(1);
      const init = chatworkApi.mock.calls[0]?.[1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers['X-ChatWorkToken']).toBe('token-from-secret');
    });

    test('CHATWORK_API_TOKEN が未設定なら 500 で、process.env にフォールバックしない', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const response = await postJsonRpc(
        MCP_URL,
        { MCP_PATH_SECRET: PATH_SECRET },
        getMeCall,
      );

      expect(response.status).toBe(500);
      expect(chatworkApi).not.toHaveBeenCalled();
    });
  });

  describe('読み取り専用モード', () => {
    test('既定ではすべてのツールを公開する', async () => {
      const client = await connect(baseEnv);
      try {
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(31);
      } finally {
        await client.close();
      }
    });

    test('CHATWORK_READ_ONLY=true なら読み取り系のツールだけを公開する', async () => {
      const client = await connect({ ...baseEnv, CHATWORK_READ_ONLY: 'true' });
      try {
        const { tools } = await client.listTools();
        expect(tools.map((tool) => tool.name).sort()).toEqual(
          [...READ_ONLY_TOOL_NAMES].sort(),
        );
      } finally {
        await client.close();
      }
    });

    test('読み取り専用モードで公開するツールは Chatwork API を GET でしか呼ばない', async () => {
      const client = await connect({ ...baseEnv, CHATWORK_READ_ONLY: 'true' });
      // 未知のキーは zod が落とすので、全ツールに同じ引数を渡せる
      const args = {
        path: { room_id: 1, message_id: '1', task_id: 1, file_id: 1 },
        query: {},
        body: {},
      };
      try {
        for (const name of READ_ONLY_TOOL_NAMES) {
          const result = await client.callTool({ name, arguments: args });
          expect(result.isError, name).toBeFalsy();
        }
      } finally {
        await client.close();
      }

      expect(chatworkApi).toHaveBeenCalledTimes(READ_ONLY_TOOL_NAMES.size);
      for (const [, init] of chatworkApi.mock.calls as [
        string,
        RequestInit,
      ][]) {
        expect(init.method).toBe('GET');
      }
    });

    test('読み取り専用モードでは書き込み系のツールを呼べない', async () => {
      const response = await postJsonRpc(
        MCP_URL,
        { ...baseEnv, CHATWORK_READ_ONLY: 'true' },
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'post_room_message',
            arguments: { path: { room_id: 1 }, body: { body: 'hello' } },
          },
        },
      );

      // 2025 年版のリクエストは SSE で返るので、本文をテキストのまま見る
      const text = await response.text();
      expect(text).toContain('post_room_message');
      expect(text).toMatch(/"isError":true|"error":/);
      expect(chatworkApi).not.toHaveBeenCalled();
    });

    test('CHATWORK_READ_ONLY の値が不正なら 500 で、ツールを公開しない', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const response = await postJsonRpc(
        MCP_URL,
        { ...baseEnv, CHATWORK_READ_ONLY: 'yes' },
        getMeCall,
      );

      expect(response.status).toBe(500);
      expect(chatworkApi).not.toHaveBeenCalled();
    });
  });

  test('wrangler.jsonc の __PACKAGE_VERSION__ が package.json の version と一致する', () => {
    const { version } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    // JSONC（コメント・末尾カンマ）を読むために TypeScript のパーサを使う
    const wranglerPath = new URL('../wrangler.jsonc', import.meta.url);
    const { config, error } = ts.parseConfigFileTextToJson(
      wranglerPath.pathname,
      readFileSync(wranglerPath, 'utf8'),
    );
    expect(error).toBeUndefined();

    const defined = (config as { define: Record<string, string> }).define[
      '__PACKAGE_VERSION__'
    ];
    expect(defined).toBe(JSON.stringify(version));
  });
});
