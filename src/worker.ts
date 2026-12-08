import { createMcpHandler } from '@modelcontextprotocol/server';
import { chatworkApiTokenStorage } from './chatworkClient';
import { createServer, parseReadOnly } from './server';

/**
 * Cloudflare Workers 用のエントリ（`wrangler.jsonc` の `main`）。
 *
 * Node の `--transport http` と違い、Chatwork のトークンはリクエストヘッダではなく
 * Worker の secret から使う。固定の Bearer ヘッダを送れないクライアント（claude.ai の
 * カスタムコネクタなど）から、1 アカウントで使うための構成。代わりに、推測できない
 * パス `/mcp/<MCP_PATH_SECRET>` だけを受け付け、それ以外はすべて 404 にする。
 * このパスを知っている人は誰でも、secret のアカウントとして Chatwork を操作できる。
 */
export interface Env {
  /** Chatwork の API トークン（secret） */
  CHATWORK_API_TOKEN?: string;
  /** エンドポイントのパスに含める秘密の文字列（secret）。URL で安全な文字で 32 文字以上 */
  MCP_PATH_SECRET?: string;
  /** `true` / `1` なら書き込み系のツールを公開しない（変数）。既定は false */
  CHATWORK_READ_ONLY?: string;
}

const MCP_PATH_PREFIX = '/mcp/';

/** パーセントエンコードされない文字だけを許す。照合はエンコード済みのパスに対して行うため */
const PATH_SECRET_PATTERN = /^[A-Za-z0-9_-]{32,}$/;

/**
 * 秘密パスの照合。最初に違う文字の位置で処理時間が変わらないよう、全バイトを比べる。
 * 長さの違いは漏れるが、長さだけでは秘密は推測できない。
 */
const timingSafeEqual = (a: string, b: string): boolean => {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < left.length; i++) {
    diff |= (left[i] ?? 0) ^ (right[i % right.length] ?? 0);
  }
  return diff === 0;
};

/** パスや設定の不備を区別できないよう、本文なしの 404 に揃える */
const notFound = () => new Response(null, { status: 404 });

const internalError = () =>
  Response.json(
    {
      jsonrpc: '2.0',
      error: { code: -32603, message: 'Internal server error' },
      id: null,
    },
    { status: 500 },
  );

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // `cat file | wrangler secret put` で末尾の改行が入っても照合や API 呼び出しが壊れないよう trim する
    const pathSecret = env.MCP_PATH_SECRET?.trim() ?? '';
    if (!PATH_SECRET_PATTERN.test(pathSecret)) {
      // 秘密そのものは出力しない
      console.error(
        '[chatwork-mcp-server] MCP_PATH_SECRET が未設定か、形式が不正です（[A-Za-z0-9_-] で 32 文字以上）',
      );
      return notFound();
    }

    const { pathname } = new URL(request.url);
    if (
      !pathname.startsWith(MCP_PATH_PREFIX) ||
      !timingSafeEqual(pathname.slice(MCP_PATH_PREFIX.length), pathSecret)
    ) {
      return notFound();
    }

    const chatworkApiToken = env.CHATWORK_API_TOKEN?.trim() ?? '';
    if (chatworkApiToken === '') {
      console.error('[chatwork-mcp-server] CHATWORK_API_TOKEN が未設定です');
      return internalError();
    }

    let readOnly: boolean;
    try {
      readOnly = parseReadOnly(env.CHATWORK_READ_ONLY);
    } catch (error) {
      console.error('[chatwork-mcp-server]', error);
      return internalError();
    }

    // ステートレス運用。リクエストごとに MCP サーバを作って使い捨てる。
    // 2025 年版のプロトコルのリクエストは、SDK が同じ factory でステートレスに処理する
    const handler = createMcpHandler(() => createServer({ readOnly }), {
      onerror: (error) => {
        console.error(
          '[chatwork-mcp-server] リクエスト処理に失敗しました:',
          error.message,
        );
      },
    });

    try {
      // トークンはヘッダではなく secret から渡す。http.ts と同じく AsyncLocalStorage 経由で
      // toolCallbacks まで届ける（nodejs_compat フラグで node:async_hooks を使う）
      return await chatworkApiTokenStorage.run(chatworkApiToken, () =>
        handler.fetch(request),
      );
    } catch (error) {
      console.error(
        '[chatwork-mcp-server] リクエスト処理に失敗しました:',
        error instanceof Error ? error.message : error,
      );
      return internalError();
    }
  },
};
