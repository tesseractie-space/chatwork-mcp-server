import { createMcpHandler } from '@modelcontextprotocol/server';
import { verifyAccessJwt } from './access';
import { chatworkApiTokenStorage } from './chatworkClient';
import { createServer, parseReadOnly } from './server';

/**
 * Cloudflare Workers 用のエントリ（`wrangler.jsonc` の `main`）。
 *
 * Node の `--transport http` と違い、Chatwork のトークンはリクエストヘッダではなく
 * Worker の secret から使う。固定の Bearer ヘッダを送れないクライアント（claude.ai の
 * カスタムコネクタなど）から、1 アカウントで使うための構成。
 *
 * tesseractie での運用: Worker の前段に Cloudflare Access（Managed OAuth）を置き、
 * claude.ai の OAuth とログインは Access が担う。Worker は Access が付ける
 * `Cf-Access-Jwt-Assertion` を検証し、通ったリクエストだけを処理する。workers.dev と
 * プレビュー URL は Access を通らないので、`wrangler.jsonc` で無効にしている。
 * （2026-12-23 までは、推測できない URL パスだけで接続を制限していた）
 */
export interface Env {
  /** Chatwork の API トークン（secret） */
  CHATWORK_API_TOKEN?: string;
  /** Zero Trust のチームドメイン（変数。例: `example.cloudflareaccess.com`） */
  ACCESS_TEAM_DOMAIN?: string;
  /** Access アプリケーションの AUD タグ（変数） */
  ACCESS_AUD?: string;
  /** `true` / `1` なら書き込み系のツールを公開しない（変数）。既定は false */
  CHATWORK_READ_ONLY?: string;
}

const MCP_PATH = '/mcp';

const plain = (status: number, message: string) =>
  new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });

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
    // Access の設定が空のときは何も処理しない（fail closed）
    const teamDomain = env.ACCESS_TEAM_DOMAIN?.trim() ?? '';
    const aud = env.ACCESS_AUD?.trim() ?? '';
    if (teamDomain === '' || aud === '') {
      console.error(
        '[chatwork-mcp-server] ACCESS_TEAM_DOMAIN か ACCESS_AUD が未設定です',
      );
      return plain(500, 'Worker is not configured');
    }

    const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
    if (jwt === null) {
      return plain(401, 'Unauthorized');
    }
    try {
      await verifyAccessJwt(jwt, { teamDomain, aud });
    } catch {
      return plain(401, 'Unauthorized');
    }

    if (new URL(request.url).pathname !== MCP_PATH) {
      return plain(404, 'Not Found');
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
