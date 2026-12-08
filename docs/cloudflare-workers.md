# Cloudflare Workers で動かす

Chatwork MCP Server を Cloudflare Workers にデプロイし、Streamable HTTP のリモート MCP サーバーとして使う手順です。claude.ai のカスタムコネクタのように、**固定の `Authorization` ヘッダを送れないクライアント**から、1 つの Chatwork アカウントで使うことを想定しています。

## しくみ

- エントリは `src/worker.ts`、設定は `wrangler.jsonc` です。ツールの定義と Chatwork API クライアントは Node 版（stdio / `--transport http`）と共通です。
- ステートレスな Streamable HTTP で動きます。リクエストごとに MCP サーバーを作り、使い捨てます。
- Chatwork の API トークンは、リクエストヘッダではなく Worker の secret（`CHATWORK_API_TOKEN`）から使います。
- 受け付けるのは `POST /mcp/<MCP_PATH_SECRET>` だけです。それ以外のパスにはすべて `404` を返します。`MCP_PATH_SECRET` が未設定のときや形式が不正なときも、すべて `404` を返します。

> [!WARNING]
> **秘密パスを含む URL を知っている人は誰でも、`CHATWORK_API_TOKEN` のアカウントとして Chatwork を操作できます。** Chatwork の API トークンは権限を絞れません。URL はパスワードと同じように扱い、共有しないでください。書き込みが不要なら、[読み取り専用モード](#読み取り専用モード)を有効にしてください。

## 設定

| 名前                 | 種類   | 必須 | 内容                                                                                    |
| -------------------- | ------ | ---- | --------------------------------------------------------------------------------------- |
| `CHATWORK_API_TOKEN` | secret | ○    | Chatwork の API トークン                                                                |
| `MCP_PATH_SECRET`    | secret | ○    | エンドポイントのパスに含める秘密の文字列。`[A-Za-z0-9_-]` だけで 32 文字以上            |
| `CHATWORK_READ_ONLY` | 変数   |      | `true` / `1` なら書き込み系のツールを公開しない。既定は `false`（すべてのツールを公開） |

secret の値の前後にある空白と改行は無視します。

## ローカルで試す

`.dev.vars`（git の管理外）に secret を書き、`wrangler dev` で起動します。

```bash
umask 077
printf 'MCP_PATH_SECRET=%s\nCHATWORK_API_TOKEN=%s\n' \
  "$(openssl rand -hex 32)" 'YOUR_CHATWORK_API_TOKEN' > .dev.vars
npm run dev:worker    # http://localhost:8787 で待ち受ける
```

別のターミナルから MCP Inspector で接続します。

```bash
SECRET=$(sed -n 's/^MCP_PATH_SECRET=//p' .dev.vars)
npx @modelcontextprotocol/inspector --cli "http://localhost:8787/mcp/$SECRET" \
  --transport http --method tools/list
npx @modelcontextprotocol/inspector --cli "http://localhost:8787/mcp/$SECRET" \
  --transport http --method tools/call --tool-name get_me
```

読み取り専用モードを試すときは `npm run dev:worker -- --var CHATWORK_READ_ONLY:true` で起動します。

## デプロイ

前提として、`npx wrangler login` などで Workers をデプロイできる Cloudflare の認証を済ませておきます。Worker の名前は `wrangler.jsonc` の `name`（`chatwork-mcp-server`）です。変えるときは、以下のすべてのコマンドに `--name <名前>` を付けてください。

### 1. Worker をデプロイする

```bash
npx wrangler deploy
```

secret を登録するまでは、すべてのリクエストに `404` を返します。

### 2. secret を登録する

値はファイルからパイプで渡します（対話入力で貼り付けると、改行が混ざることがあるため）。ファイルは登録したら削除し、秘密パスはパスワードマネージャーなどに保管してください。

```bash
umask 077
dir=$(mktemp -d)                                      # リポジトリの外に置き、誤ってコミットしない
openssl rand -hex 32 > "$dir/path-secret.txt"         # 秘密パスを作る
"${EDITOR:-vi}" "$dir/chatwork-token.txt"             # Chatwork の API トークンを書き込む

cat "$dir/chatwork-token.txt" | npx wrangler secret put CHATWORK_API_TOKEN
cat "$dir/path-secret.txt" | npx wrangler secret put MCP_PATH_SECRET
```

secret の登録はすぐに反映されます。再デプロイは不要です。

### 3. 動作を確かめる

```bash
URL="https://chatwork-mcp-server.<your-subdomain>.workers.dev"

curl -s -o /dev/null -w '%{http_code}\n' -X POST "$URL/"         # 404
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$URL/mcp"      # 404
npx @modelcontextprotocol/inspector --cli "$URL/mcp/$(cat "$dir/path-secret.txt")" \
  --transport http --method tools/list

rm -r "$dir"    # 秘密パスを保管してから消す
```

## claude.ai のカスタムコネクタに登録する

1. claude.ai の「設定」→「コネクタ」で、「カスタムコネクタを追加」を選ぶ
2. 名前（例: `Chatwork`）と、URL `https://chatwork-mcp-server.<your-subdomain>.workers.dev/mcp/<MCP_PATH_SECRET>` を入力する
3. OAuth の詳細設定（Client ID / Client Secret）は空のまま追加する
4. 会話でコネクタを有効にし、`get_me` などで動くことを確かめる

画面の名称は変わることがあります。カスタムコネクタは Anthropic のサーバーから接続されるため、Worker はインターネットから届く場所（`workers.dev` やカスタムドメイン）に置く必要があります。

## 読み取り専用モード

`CHATWORK_READ_ONLY=true` にすると、Chatwork API を GET で呼ぶ 15 個のツールだけを公開します。メッセージの投稿・編集・削除、既読・未読の変更、タスクやチャットの作成・変更などは公開されません（一覧は `src/server.ts` の `READ_ONLY_TOOL_NAMES`）。

`wrangler.jsonc` に `vars` を足してデプロイします。

```jsonc
  "vars": {
    "CHATWORK_READ_ONLY": "true",
  },
```

`npx wrangler deploy --var CHATWORK_READ_ONLY:true` でも有効になりますが、次に `--var` なしでデプロイすると元に戻ります。

同じ環境変数は Node 版（stdio / `--transport http`）でも使えます。

## 運用上の注意

- **ログ**: Workers Logs はリクエストの URL を記録するため、`wrangler.jsonc` で `observability` を無効にしています。`npx wrangler tail` も URL（秘密パス）を表示するので、出力を共有しないでください。
- **秘密パスの変更**: 新しい値で `MCP_PATH_SECRET` を登録し直し、コネクタの URL を更新します。古い URL はすぐに使えなくなります。
- **トークンの変更**: Chatwork でトークンを再発行したら、`CHATWORK_API_TOKEN` を登録し直します。
- **GET / DELETE**: ステートレス運用のため、秘密パスへの `GET` と `DELETE` には `405` を返します。
