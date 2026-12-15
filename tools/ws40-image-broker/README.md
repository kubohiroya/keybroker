# Keybroker：WS40 OpenAI画像生成の中継

Copilotを置き換えず、Web教材の④に「OpenAI画像生成」を追加する。発展モードの `rejected` でも利用できる。中継を設定しない限り、公開教材にはOpenAIの選択肢は出ない。

## 配置

Node.js 24。追加npm依存なし。既存のkeybroker標準プロセスとは（別ポート・別設定）のランナーです。RealtimeやCandy Houseの入口をインターネットに出さないでください。学校が利用を許可し、参加者向けのデータ取り扱いと代替手順を確認してから有効にする。授業専用のOpenAI APIプロジェクトのキーを中継ホストのシークレットにだけ置く。チャット、GitHub、Pages、教材、ブラウザ、参加者コードにAPIキーを記録しない。

### 初回の起動（標準：メモリ方式）

非公開の `.env.ws40`（権限600、Git管理外）の例です。SQLiteの設定は不要です。

```dotenv
OPENAI_API_KEY=<授業専用のキー>
WS40_ALLOWED_ORIGINS=https://kubohiroya.github.io
WS40_EVENT_LIMIT=120
```

1. リポジトリ直下で `node --env-file=.env.ws40 tools/ws40-image-broker/main.mjs` を実行します。サーバーはループバックの8091番ポートで待ち受けます（変更するなら `PORT`）。標準では、各6回まで・4時間有効な個別コード24個を、非公開の `ws40.codes`（権限600）に書き出します。必要なら `WS40_CODE_COUNT`、`WS40_USES_PER_CODE`、`WS40_VALID_HOURS`、`WS40_CODES_PATH` を変更します。コードはログに出しません。参加者に個別配布し、教材やQRには載せないでください。
2. コードの期限・残回数・全体の使用回数はメモリだけに置きます。**単一プロセスで運用し、授業中の自動再起動や複数起動は避けてください。** 停止すると旧コードはすべて失効します。既存のコード一覧は上書きせず、同じパスでは再起動に失敗します。途中で再開する場合は、残り予算に合わせて `WS40_EVENT_LIMIT` を設定し、別の非公開 `WS40_CODES_PATH` を指定してコードを再配布してください。既存の一覧は公開せず、不要になったら削除します。
3. HTTPSのリバースプロキシで **`/api/ws40/image` だけ**を公開します。バックエンドは127.0.0.1。プロキシの要求サイズは3 MiBまで、生成結果を待つ読み取りタイムアウトは100秒程度とし、本文・`X-Workshop-Code`・上流認証ヘッダーをログに記録しません。
4. 教材のリポジトリ変数 `WS40_IMAGE_BROKER_URL` に `https://中継先のホスト/api/ws40/image`（公開してよいURLのみ）を設定し、Pagesを再配信します。教材URLに `?openai=1` を付けたときだけ表示されます。専用のテストコードと教材絵で事前に生成・取り込みと会場の回線を確認してください。

### 再起動後も回数を引き継ぐ場合（SQLite方式）

同じ設定ファイルに `WS40_STORAGE=sqlite` と、非公開の書き込み可能な場所を指す `WS40_LEDGER_PATH=/var/lib/keybroker/ws40-event.sqlite` を加えます。前のリリースから既存のSQLiteを引き続き使う場合も、明示的にこのモードを設定してください。回ごとに専用のSQLiteを使い、コードの発行後は同じ設定ファイルでサーバーを起動します。

```sh
umask 077
node --env-file=.env.ws40 tools/ws40-image-broker/issue-codes.mjs 24 6 4 > workshop.codes
node --env-file=.env.ws40 tools/ws40-image-broker/main.mjs
```

中継は [Images Edits API](https://developers.openai.com/api/reference/resources/images/methods/edit) の固定宛先に対して、GPT-Image-2.6 Flare、1024×1024、medium、透過PNGを1枚だけ要求する。1枚（rejected）または2枚（kime）の縮小済みPNGと短い表情・動作補足だけを受ける。URLによる素材取得、任意のモデル指定・API転送は受けない。画像とプロンプトは中継側で保存しない。利用回数はOpenAIへの送信前に消費する。失敗やタイムアウトでも請求される可能性があるため自動返金・再送はしない。CORSは認証ではなく、毎回コードを照合する。授業中に上限が来たら予備の絵へ進める。

`node --test tools/ws40-image-broker/self-test.mjs` は上流を模擬するため課金・画像の外部送信は発生しない。本番キー入りの設定・コード・SQLiteはコミットしない。
