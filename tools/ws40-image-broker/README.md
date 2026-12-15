# Keybroker：WS40 OpenAI画像生成の中継

Copilotを置き換えず、Web教材の④に「OpenAI画像生成」を追加する。発展モードの `rejected` でも利用できる。中継を設定しない限り、公開教材にはOpenAIの選択肢は出ない。

## 配置

Node.js 24。追加npm依存なし。既存のkeybroker標準プロセスとは（別ポート・別設定）のランナーです。RealtimeやCandy Houseの入口をインターネットに出さないでください。学校が利用を許可し、参加者向けのデータ取り扱いと代替手順を確認してから有効にする。授業専用のOpenAI APIプロジェクトのキーを中継ホストのシークレットにだけ置く。チャット、GitHub、Pages、教材、ブラウザ、参加者コードにAPIキーを記録しない。

1. サーバー側で `OPENAI_API_KEY`、`WS40_LEDGER_PATH`（非公開の書き込み可能ディレクトリにある絶対パス）、`WS40_ALLOWED_ORIGINS=https://kubohiroya.github.io`、`WS40_EVENT_LIMIT=120`、必要なら `PORT`（既定8091）を設定する。回ごとに専用のSQLiteを使う。上限120は例。未設定の上限やオリジンでは起動しない。
2. 同じDBパスで `umask 077; node tools/ws40-image-broker/issue-codes.mjs 24 6 4 > workshop.codes` 。24人に1つずつ私的に配布する。コードは4時間有効、各6回まで、全体上限は別に120回。QRや公開ページに共有コードを載せない。配布後はコード一覧を安全に保管または削除する。失効させる場合はサーバーを停止するか、運営手順で当該開催回を無効化する。
3. `node tools/ws40-image-broker/main.mjs` で起動し、HTTPSのリバースプロキシで **`/api/ws40/image` だけ**を公開する。バックエンドは127.0.0.1。プロキシの要求サイズは3 MiBまで、生成結果を待つ読み取りタイムアウトは100秒程度とし、本文・`X-Workshop-Code` ・上流認証ヘッダーをログに記録しない。学校回線でCORSを含めて到達を確認する。
4. Pagesのリポジトリ変数 `WS40_IMAGE_BROKER_URL` に `https://中継先のホスト/api/ws40/image`（公開してよいURLのみ）を設定して再配信する。変数を外して再配信すれば選択肢は消える。急いで止める場合は先に中継を停止する。
5. 事前に架空の棒人間・教材絵・テスト用コードで1〜2回だけ実際に生成し、取り込み、ゲストWi-Fi、当該プロジェクトの料金・回数制限を確認する。Copilot、OpenAI、予備の絵は独立して選べる。

中継は [Images Edits API](https://developers.openai.com/api/reference/resources/images/methods/edit) の固定宛先に対して、GPT-Image-2.6 Flare、1024×1024、medium、透過PNGを1枚だけ要求する。1枚（rejected）または2枚（kime）の縮小済みPNGと短い表情・動作補足だけを受ける。URLによる素材取得、任意のモデル指定・API転送は受けない。画像とプロンプトは中継側で保存しない。期限・回数はSQLiteに保存し、OpenAIへの送信前に消費する。失敗やタイムアウトでも請求される可能性があるため自動返金・再送はしない。CORSは認証ではなく、毎回コードを照合する。授業中に上限が来たら予備の絵へ進める。

`node --test tools/ws40-image-broker/self-test.mjs` は上流を模擬するため課金・画像の外部送信は発生しない。本番キー入りの設定・コード・SQLiteはコミットしない。
