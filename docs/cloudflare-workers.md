# Cloudflare Workers で動かす（tesseractie の運用）

Chatwork MCP Server を Cloudflare Workers にデプロイし、Streamable HTTP のリモート MCP サーバーとして claude.ai のカスタムコネクタから使う手順です。

> [!NOTE]
> この fork（tesseractie-space/chatwork-mcp-server）の main だけの構成です。Cloudflare Access での認証は tesseractie の運用に合わせたもので、upstream（chatwork/chatwork-mcp-server）への PR には入れません。

## しくみ

```
claude.ai ──OAuth（Access が発行・検証）──> chatwork-mcp.tesseractie.co.jp（Cloudflare Access）
          ──> Worker（Cf-Access-Jwt-Assertion を検証）──> Chatwork API（secret のトークン）
```

- エントリは `src/worker.ts`、設定は `wrangler.jsonc` です。ツールの定義と Chatwork API クライアントは Node 版（stdio / `--transport http`）と共通です。
- ステートレスな Streamable HTTP で動きます。リクエストごとに MCP サーバーを作り、使い捨てます。
- claude.ai の OAuth とログインは、Cloudflare Access の Managed OAuth が担います。Access アプリと DNS は tesseractie-cloudflare-tf-general の `mcp_workers.tf`（`chatwork_mcp`）で管理しています。ログインできる人は、ほかの MCP Workers と共通のポリシーで決まります。
- Worker は、Access が付ける JWT（`Cf-Access-Jwt-Assertion`）の署名・aud・iss・有効期限を確かめます（`src/access.ts`）。
  - JWT がない、または正しくない: `401`
  - `ACCESS_TEAM_DOMAIN` か `ACCESS_AUD` が空: すべて `500`（fail closed）
  - `/mcp` 以外のパス: `404`
- workers.dev とプレビュー URL は Access を通らないので、無効にしています。
- Chatwork の API トークンは、リクエストヘッダではなく Worker の secret（`CHATWORK_API_TOKEN`）から使います。

> [!WARNING]
> Access でログインできる人は誰でも、`CHATWORK_API_TOKEN` のアカウントとして Chatwork を操作できます。Chatwork の API トークンは権限を絞れません。書き込みが不要なら、[読み取り専用モード](#読み取り専用モード)を有効にしてください。

## 設定

| 名前                 | 種類   | 必須 | 内容                                                                                                              |
| -------------------- | ------ | ---- | ----------------------------------------------------------------------------------------------------------------- |
| `CHATWORK_API_TOKEN` | secret | ○    | Chatwork の API トークン                                                                                          |
| `ACCESS_TEAM_DOMAIN` | 変数   | ○    | Zero Trust のチームドメイン（`wrangler.jsonc` に記入済み）                                                        |
| `ACCESS_AUD`         | 変数   | ○    | Access アプリの AUD タグ。tf-general の apply ジョブのログの Outputs（`mcp_workers_access_aud.chatwork_mcp`）の値 |
| `CHATWORK_READ_ONLY` | 変数   |      | `true` / `1` なら書き込み系のツールを公開しない。既定は `false`（すべてのツールを公開）                           |

secret と変数の値の前後にある空白と改行は無視します。

## ローカルで試す

ローカルには Access がないので、`wrangler dev` では認証まわりの応答（`401` / `404` / `500`）だけを確かめられます。ツールの動作は `npm test`（`src/worker.test.ts`）で、テスト用の鍵で署名した JWT を使って確かめています。

```bash
npm run dev:worker -- --var ACCESS_AUD:dummy    # http://localhost:8787
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:8787/mcp    # 401
```

## デプロイ

前提:

- tesseractie-cloudflare-tf-general の `chatwork_mcp` が apply 済みで、`wrangler.jsonc` の `ACCESS_AUD` に値が入っていること
- `npx wrangler login` で Workers をデプロイできる認証を済ませていること
- tesseractie-workspace の中では、`.envrc` が読み取り専用の `CLOUDFLARE_API_TOKEN` を読み込みます。wrangler はこちらを優先して失敗するので、`env -u CLOUDFLARE_API_TOKEN` を付けて実行します

```bash
env -u CLOUDFLARE_API_TOKEN npx wrangler deploy
```

`CHATWORK_API_TOKEN` は Worker（`chatwork-mcp`）に登録済みなので、登録し直す必要はありません。トークンを変えるときは、値をファイルからパイプで渡します（対話入力で貼り付けると、改行が混ざることがあるため）。

```bash
umask 077
dir=$(mktemp -d)                                  # リポジトリの外に置き、誤ってコミットしない
"${EDITOR:-vi}" "$dir/chatwork-token.txt"         # Chatwork の API トークンを書き込む
cat "$dir/chatwork-token.txt" | env -u CLOUDFLARE_API_TOKEN npx wrangler secret put CHATWORK_API_TOKEN
rm -r "$dir"
```

### 動作を確かめる

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://chatwork-mcp.tesseractie.co.jp/mcp    # 401（Access が返す）
```

## claude.ai のカスタムコネクタに登録する

1. claude.ai の「設定」→「コネクタ」で、「カスタムコネクタを追加」を選ぶ
2. 名前（例: `Chatwork MCP`）と、URL `https://chatwork-mcp.tesseractie.co.jp/mcp` を入力する
3. サインイン方法は「OAuth」のまま、クライアント ID などは空で追加する（Access の Dynamic Client Registration を使う）
4. 「連携」を押し、Access のログイン画面でログインする
5. 会話でコネクタを有効にし、`get_me` などで動くことを確かめる

サインイン方法や URL は、あとから変えられません。変えるときは、コネクタを削除して追加し直します。画面の名称は変わることがあります。

## 読み取り専用モード

`CHATWORK_READ_ONLY=true` にすると、Chatwork API を GET で呼ぶ 15 個のツールだけを公開します。メッセージの投稿・編集・削除、既読・未読の変更、タスクやチャットの作成・変更などは公開されません（一覧は `src/server.ts` の `READ_ONLY_TOOL_NAMES`）。

`wrangler.jsonc` の `vars` に `"CHATWORK_READ_ONLY": "true"` を足してデプロイします。`npx wrangler deploy --var CHATWORK_READ_ONLY:true` でも有効になりますが、次に `--var` なしでデプロイすると元に戻ります。

同じ環境変数は Node 版（stdio / `--transport http`）でも使えます。

## 運用上の注意

- **ログ**: Workers Logs を有効にしています。リクエストの本文（メッセージの内容など）は記録されません。
- **トークンの変更**: Chatwork でトークンを再発行したら、`CHATWORK_API_TOKEN` を登録し直します。
- **GET / DELETE**: ステートレス運用のため、`/mcp` への `GET` と `DELETE` には `405` を返します。
- **ChatGPT など、claude.ai 以外から使うとき**: Access アプリの OAuth の戻り先（tf-general の `allowed_uris`）に、そのクライアントのコールバック URL を足します。
