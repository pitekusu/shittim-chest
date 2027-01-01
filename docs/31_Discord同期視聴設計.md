---
aliases: [アロプラ安倍ちゃんねる, Discord Activity, 同期視聴]
tags: [project, shittim-chest, discord, records]
status: current
created: 2027-01-01
updated: 2027-01-02
---

# Discord同期視聴設計

[文書索引](00_シッテムの箱_ドキュメント索引.md) ／ [Discord受付](11_Discord詳細設計.md) ／ [議事録と動画](24_シッテムの箱%20議事録設計.md) ／ [配信](15_GitHub・CI-CD詳細設計.md)

## 参加する人の操作

指定サーバーで一人がいつものメインチャットで `/tv` を実行すると、「参加」ボタン付きの招待が1件表示される。招待した人もほかの人も、同じボイスチャンネル（VC）に入って「参加」を押す。参加者がコマンドを打ち直す必要はない。
通話のアプリランチャーで「シッテムの箱」を選ぶ方法と、参加中のVCのチャットから `/tv` を実行する方法も使える。
直接起動した場合は同じVCで進行中のアクティビティに参加する。Discordで初めて開くときは本人確認を許可する。通話に入る前に画面を開いた場合は、同じVCに参加してから「もう一度接続」を押す。
音声付きの自動再生が制限されたら「視聴を開始」を押す。ほかの人の再生位置は変わらない。

1. 最初に参加確認が完了した人がホスト。待機中のポスターと「クリスマス特別編」「枕元に置けないプレゼント」「4:06」を確認し「みんなで再生」を押す。
2. ホストが一時停止・再開・シーク・最初からの再生を操作する。終了後は「もう一度みんなで見る」で再放送できる。
3. 音量、消音、日本語字幕、全画面、再生位置の再同期は各自の端末で操作する。全画面はブラウザーの許可がある場合に表示する。端末によっては音量は本体の音量キーで調整する。
4. ホストが抜けると、残っている参加者のうち参加順が先の人に引き継ぐ。全員が退出した後の起動は新しい待機画面になる。

[Webの個別視聴](https://shittim.pitekusu.dev/arona?movie=opening)と3D版は引き続き公開する。視聴画面のURLを単独で開いても同期には参加できない。
配信、[Portalの有効化](#公開と停止の手順)、実機での受入は別々に確認する。Discoveryは使わない。

## 画面と動画

[共通デザインシステム](30_共通デザインシステム.md)の紺色の帯、円形のS、LINE Seed JP、生成りの主ボタンを使う。
待機・終了時はポスターの全面を見せる。映像は16:9を保ち、再生中は2.6秒の無操作で上下の操作部を隠す。
マウス、タップ、キーボードで再表示し、フォーカス中は操作できる状態を維持する。読み込みや自動補正後の再生再開では、隠れた操作部を再表示しない。停止中は操作部が映像を覆わないようにする。
時間、人数、その回のホストと自分の番号、同期状態を表示する。認証中、参加拒否、読み込み待ち、再接続中、再試行可能なエラーを区別する。
[モバイルの安全領域](https://docs.discord.com/developers/activities/development-guides/mobile)と横画面、縮小表示、動きの軽減を考慮する。
`playsInline` と[自動再生拒否時の操作](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay)を用意し、字幕は WebVTT のテキストだけを表示する。

| 初回の素材 | 既存の公開オブジェクト | 確認値 |
|---|---|---|
| 本編 | `assets/christmas-BdEDgTNW.mp4` | 102,757,348 bytes、246.000秒、H.264 High、1920×1080、60fps、AAC 48kHz ステレオ |
| 字幕 | `assets/christmas-BnaDhYKp.vtt` | 6,495 bytes、日本語83キュー |
| ポスター | `assets/christmas-RUcMb5L3.webp` | 437,240 bytes |

既存の本編は平均約3.34Mbps。ビルドで素材の種類と本編のSHA-256を照合し、同じオブジェクトを再利用する。
既存のCloudFront直配信ではRangeに206、正しいContent-Type、キャッシュヒットを確認した。
Chromiumから184.25秒、18.25秒、243.25秒へのシーク完了は順に131、83、138ms。音声デコードも進んだ。
[CloudFrontのRange GET](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RangeGETs.html)の結果はDiscordプロキシ通過の保証にならない。
2027年1月1日に有効化したDiscordプロキシ経由でも本編の先頭、中央、末尾、先頭の再取得はすべて206で、範囲・サイズ・MIME・内容を照合した。字幕83キューとポスターは全体と部分取得が一致した。
ブラウザーでプロキシ上の公開素材を再生し、上記3位置へのシークは126、76、142ms。音声デコードと動画のキャッシュヒットを確認した。
プロキシはHTMLにスクリプトを追加する。参照するJS・CSSの配信内容を本番と照合する。ここまでの検査に利用者のログイン、Discordクライアントや通話は含まない。
実機で停止や全量の再取得が続く場合に、短いセグメント、低ビットレート版やHLSを検討する。初版は再圧縮しない。

## 実装の配置と配信経路

既存の `apps/records-web` で独立した `activity/index.html` をVite+で別ビルドする。
別プロジェクトに分けるとロック・フォント・ライセンス・ビルド検査・Web配信の管理が重なる。
`src/video/playback.ts` の再生・音量・字幕設定を個別視聴と共有し、`src/activity` でSDK接続、同期計算、Reactの表示を分ける。
議事録のルーター・認証情報・初期JavaScriptにはSDKを載せない。Androidアプリの認証・オフライン契約も維持する。

| 配信先 | 配信と制限 |
|---|---|
| `/activity`、末尾 `/`、`/index.html` | 専用CloudFront Functionで同じHTMLへ解決。キャッシュ無効、noindex、カメラ・マイク・位置情報を禁止。埋め込みはDiscordの本番・PTB・Canaryの明示したオリジンだけ |
| `/activity/assets/*` | 単一のファイル名と許可した拡張子を検証し、OAC付きの既存S3 `/assets/*` へ解決。バージョン付き静的資産をキャッシュ。動画本体はLambdaとAPI Gatewayを通らない |
| `/activity/api/*` | 既存の東京リージョンのHTTP APIと専用Lambdaの `live` エイリアスへ。POSTとJSONだけを受理。CloudFrontはCookie・クエリー・議事録用の認証ヘッダーを転送しない。レスポンスはキャッシュしない |
| 上記以外 | Activity配下の不明なファイルは拒否。既存の議事録、公開情報、APIには `frame-ancestors 'none'` と `X-Frame-Options: DENY` を維持 |

Discordの[ネットワーク仕様](https://docs.discord.com/developers/activities/development-guides/networking)に合わせ、プロキシ上では `/assets/…` と `./api/…` を使う。
SDKのクライアントIDにはDiscordの配信ホストの先頭部分を使う。ホスト名やURLに含まれる値は認可の根拠にしない。
`@discord/embedded-app-sdk` 2.5.0（MIT）には[Zodのメモリ消費に関する勧告](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)の対象となる3系が同梱される。
固定したpnpmパッチでESM・CommonJSともZod 4.6.7の公開APIへ接続する。生成済み型宣言だけが `zod/v3` の互換型を使う。
ビルドで3系や内蔵コードの混入、RPC本文のログ出力、未定義の列挙値と不正な認証応答の扱いを検査する。公式SDKの対応時にはパッチと上書きを外して再検証する。

## 認証と信頼境界

- `/tv` は司会のGuild専用チャットコマンド。討論受付と同じ未加工本文の署名・時刻検証を通し、司会アプリ、Guild、起動元チャンネルを確認する。
  [通常のテキスト（0）とVC（2）](https://docs.discord.com/developers/resources/channel#channel-object-channel-types)を区別し、テキストからの起動は `/shittim` の許可先 `allowed_channel_ids` に限る。VCのチャットなら入室時に通話先との一致が必要。スレッド、ステージ、DMからの起動は受け付けない。
  メインチャットの `/tv` は初回応答 `CHANNEL_MESSAGE_WITH_SOURCE`（4）で「参加」ボタンを1個付けた公開メッセージを返す。メンション、招待URL、通話先や参加者名を含めない。
  「参加」は署名付きのボタン操作（3）として、許可先と現在のアプリ、元のBot投稿、ボタンの種類と有効性を確認し、`LAUNCH_ACTIVITY`（12）だけを返す。実行者との一致やプロセス内の登録状態には依存しない。VCチャットとEntry Pointは直接（12）を返す。
  全経路で追加の招待を送らない。Entry Point はメッセージを自動投稿しない `APP_HANDLER`（1）を維持する。Discordの利用中表示は別に扱う。どの起動応答も視聴用の鍵やホスト権限を発行しない。
  [初回応答の期限](https://docs.discord.com/developers/interactions/receiving-and-responding#interaction-response-object)は3秒。専用Lambdaの初期化だけで2.81〜3.53秒かかる例があったため、受付はこの関数やDiscord RESTの応答を待たない。通話先は専用APIで確認する。
  [discord.pyの起動API](https://discordpy.readthedocs.io/en/stable/interactions/api.html#discord.InteractionResponse.launch_activity)はGateway側で使う。同一Interactionに両方から応答しない。
  HTTP受付で許可外の起動元には本人だけに案内を返す。視聴室に入るときに通話参加を確認できなければ、映像を取得せず画面で再接続を案内する。Gatewayの場合は接続中のBotが起動前にも通話を確認する。BotはVCに入らず、討論や課金処理を起こさない。
- [起動応答](https://docs.discord.com/developers/activities/how-activities-work#interaction-response)では通話先を指定できない。Discordは[テキスト内で開いたまま通話に参加](https://support-apps.discord.com/hc/en-us/articles/26593412574359-How-to-Use-Apps)できる。招待ボタンは通話を移動させない。特定のVC名やIDは設定しない。
- アクティビティは[公式SDK](https://github.com/discord/embedded-app-sdk)で `ready` を待ち、[authorize](https://docs.discord.com/developers/developer-tools/embedded-app-sdk#authorize) を `identify` とPKCE S256で実行する。
  `POST join` が受け取るのは `instanceId`、使い切りの認可コードと検証子の3項目だけ。サーバーから[PKCEでコード交換](https://docs.discord.com/developers/topics/oauth2#pkce)を行う。`client_id`、`grant_type`、`code`、`code_verifier` のみを送り、通常Webのクライアントシークレットとリダイレクト先は使わない。
  [RFC 6749 §5.1](https://www.rfc-editor.org/rfc/rfc6749#section-5.1)に従い `Bearer` の大文字と小文字を区別しない。交換応答の任意項目 `scope` の文字列全体との比較は、本人確認を許可した人も拒否する場合があった。毎回、発行されたアクセストークンで[現在の認可情報](https://docs.discord.com/developers/topics/oauth2#get-current-authorization-information)を取得する。アプリの一致、本人のID、`scopes` 配列に `identify` が含まれることをすべて必須とし、ほかの権限は使わない。
  [インスタンスの識別子](https://docs.discord.com/developers/activities/development-guides/multiplayer-experience#using-instanceid)はSDKの構築時から参照できる。権限付きのクライアント操作やイベント購読を行わないため、`authenticate` でDiscordのトークンを画面へ渡す必要はない。認可情報の取得以外にアクセストークンを使わず、更新トークンも含めサーバーの処理内で破棄する。
  初期化と参加照合を含む入室通信は最大15秒待つ。再接続や視聴用の鍵の期限切れでは新しい検証子と認可コードを用いる。
  認証が拒否された場合のログは固定の原因区分とHTTP状態に限る。Discordのエラー本文や識別子、認可情報は残さない。画面では認証の拒否（`auth`）、通話不在や不一致（`voice`）、それ以外の参加拒否を区別する。
- サーバーは本人確認後に有効フラグを確認し、Botで[Activity Instance](https://docs.discord.com/developers/resources/application#get-application-activity-instance)のアプリ・インスタンス・場所（`gc`）・対象Guild・参加者一覧を取り、[Voice State](https://docs.discord.com/developers/resources/voice#get-user-voice-state)の本人と通話先を照合する。
  Instanceの場所が許可済みのメインチャットなら、本人が参加する通常VCを別に取得する。ほかの場所ならInstanceのチャンネルと通話先の一致が必要。Botで確認したチャンネルの種別だけを最大60秒再利用し、誰がどの通話に参加しているかは毎回照合する。
  DM、他サーバー、他VC、参加していない人、偽装したフィールドを拒否。Discord上の個別チャンネルの権限を尊重する。Botには対象VCの閲覧・接続権限が必要。
- [Proxy Authentication](https://docs.discord.com/developers/activities/development-guides/multiplayer-experience)はベータのため使用しない。公式OAuthとBotのREST照合ならプロキシの署名ヘッダーの転送や専用鍵の管理が不要で、VCと現在の参加状態も確認できる。
  アプリ認証やプロキシ到達だけでは同期の権限を付与しない。Discordの認可情報はメモリ内で扱う。議事録のCookie、モバイルの認証情報、ブラウザーの永続ストレージを使わない。
- `POST state` は正本の取得、`POST control` はホストの操作、`POST leave` は自分の参加の失効に限る。
  JSONのサイズは2,048文字以内。追加フィールド、重複キー、不正な型や位置を拒否する。API Gatewayの秒間上限／バーストは `state` 120/60、`join` 3/10、`control` 5/5、`leave` は既定の10/20。ホスト操作は200ms以上空ける。Discordの429は待ち時間を引き継ぎ、結果不明の操作を再送しない。
- 実行ロールは既存SSMのOAuth設定、司会Bot用トークン、許可先を持つ版指定のRuntime設定の3件と、Sessionテーブルの `ACTIVITY#*` への GetItem、PutItem、DeleteItem に限定する。受付Lambdaには視聴用Lambdaの呼び出し権限やBotトークンの読み取り権限を与えない。Recordsを先に配信する間と旧版への復元に備えて、専用APIは直前の受付だけが使う内部照会にも対応する。API Gatewayからその処理は選択できない。APIログはリクエストID・経路・結果・所要時間・応答サイズに限定する。
  [規約](https://shittim.pitekusu.dev/terms)、[ポリシー](https://shittim.pitekusu.dev/privacy-policy)と[削除窓口](https://shittim.pitekusu.dev/data-deletion)を維持する。
  個人の視聴履歴は作らず、通話内容を取得しない。参加情報をAIへ送らない。処理ログの保持は90日、バックアップは最長35日分。Discord側の利用中表示・履歴の公開範囲は本人の設定にも依存する。

## 同期と退出

`WATCH_PARTY` の単位は[Discordのインスタンス](https://docs.discord.com/developers/activities/development-guides/multiplayer-experience)。
Sessionテーブルの `PK=ACTIVITY#` とインスタンスのダイジェスト、`SK=WATCH_PARTY#2` の1項目に状態をまとめる。
VCを照合できない旧形式（`SK=WATCH_PARTY`）の権限や再生位置を引き継がず、旧項目は既存のTTLに任せる。形式を切り替えるときは再入室で本人と現在のVCを確認する。
番組ID・版、再生状態、基準位置・基準時刻、revision、直近操作時刻、参加順、確認時刻・失効時刻を正本にする。
Discordの識別子はその回に限定したダイジェスト、視聴用の256ビット乱数はハッシュ値で保存する。クライアントに返すのは自分の鍵と番号、ホスト番号、人数、番組と同期に必要な値だけ。

- 最初の参加を確定するときに、実際のVCの識別子をインスタンスごとに変換して同じ項目に記録する。参加者のいる室に別のVCから合流することはできない。メインチャットが共通でも別の通話の状態を共有しない。全員が退室・失効したあとは次の最初の参加者が通話先を決める。
- 参加時と操作時、視聴中は参加者ごとに15秒間隔で再照合する。通話先の変更を検出したら、その参加を取り消す。再参加は以前の鍵を取り替える。期限は発行から1時間、最終確認から45秒の早い方。失効後の復帰には再認証が必要。
- 確認できた退出時にその参加を除き、残る人の先頭をホストとする。終了通知が届かなくても照合と期限で引き継ぐ。最後の退出時は条件付き削除。DynamoDBのTTLによる物理削除を待たず、全員が失効した項目は新規参加時に初期化する。
- 強い整合性の読み取りとランダムな更新タグの条件付き書き込みを使う。同じタグに複数の書き込みは成功しない。
  操作は現在のホスト、revision、有効期限、Discordの参加状態を確認し、古い操作は409で拒否する。古い参加者一覧で新規・更新済みの参加を消さない。書き込みは参加、退出、再照合、状態変更時に限る。通常の取得では書き込まない。
- 再生位置は `min(総時間, 基準位置 + max(0, サーバー現在時刻 − 基準時刻))`。停止中は位置を固定し、終端は読み取り時に求める。
  端末は単調増加時計を使い、往復からサーバー処理時間を引いた半分を片道と見積もる。直近10件のうちネットワーク遅延が最小の標本を使い、復帰時に再推定する。
  同じrevisionの同時刻以前の応答と古いrevisionを捨てる。
- 通常420ms間隔で次の取得を送り、一つの端末内で取得を重ねない。非表示時は4秒間隔、通信失敗時は再生を止め最長8秒まで待ちを延ばす。
  端末内は250msごとに確認。ずれが80ms未満なら等速、360ms以下なら音程を保ちながら速度を最大±3.5%補正し、それを超えたらシークする。操作・手動同期・復帰時と停止時の許容差は45ms。
  読み込み中の繰り返しシークを避けるため、通常の補正には次のフレームを再生できる状態を必要とする。再生中に遅れを自動で取り戻すときは、直前のシークで映像を待った時間を現在位置に加える。先読み分は最大360ms、かつ残り時間の半分までとする。停止中、先行時、ホスト操作・手動同期・復帰時は加算しない。完了後の1.5秒は自動での再シークを控える。ホスト操作や手動同期は優先する。
  動画を先読みしない端末では再生要求が読み込みの契機になる。休止中に単調増加時計が止まる環境に備え、再認証が必要な長期切断の判定には端末の日時を使う。認可の期限はサーバーで判定する。

### 通信方式の比較

| 候補 | 同期・復帰 | コスト・実装・権限 |
|---|---|---|
| 採用したHTTP API | 取得間隔分の操作遅延。端末で進行を補間し、復帰時に正本を再取得できる | 既存のHTTP API・CloudFront・DynamoDBを共有。5経路と1関数。取得回数に応じて課金 |
| API Gateway WebSocket | プッシュで操作を早く届けられる。切断復帰後の欠落や順序逆転には正本が必要 | Discordプロキシは対応する。接続時間とメッセージの単価は低いが、接続登録、接続時と操作ごとの認可、配信先管理、送信権限と失効処理が増える |
| 長いHTTP待機やSSE | 更新時に即時応答できる場合がある。途中切断時には再取得が必要 | 応答のバッファリングやタイムアウトをプロキシ込みで検証する必要がある。Lambdaの待機時間と同時実行枠を消費する |

通常2〜10人なら取得は約5〜24回/秒。追加の常時稼働サーバー、専用動画基盤、WebSocket APIは作らない。
1室50人はデータ上限。27人以上は人数×16msまで取得間隔を広げる。
[Lambdaの同期呼び出し上限](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)は予約同時実行数8で毎秒約80件。
複数室を含めた数十人の利用前に負荷・Discordの制限と遅延を再測定し、必要ならWebSocketへ切り替える。

## 検証方法と測定値

2027年1月1日、招待と再生遅延の補正を反映し、Linuxの同一ホストでChromium 161.0.8219.4を起動し、960×640の独立したBrowserContext 6個を使用した。
各画面で公式SDKを読み込み、Discord親フレームのRPC応答・本人確認・保存先をテスト用に置き換えた。
本編MP4、Webの補正処理、Pythonハンドラーと状態遷移は実装を使用した。API片道に順に30、20、30、40、60、80msの遅延を加え、動画はローカルから配信した。
実際のDiscord、モバイル端末、複数台の時計や広域ネットワークの測定は別途必要になる。

| 指標 | 標本数 | 中央値 | p95 | 最大 |
|---|---:|---:|---:|---:|
| 再生位置の最大値と最小値の差 | 1,145 | 7.09ms | 22.69ms | 38.42ms |
| 操作から各ゲストへの反映 | 160 | 355.15ms | 547.1ms | 595.9ms |
| 操作から最後のゲストへの反映 | 32 | 497.35ms | 584.4ms | 595.9ms |
| うち一時停止 | 10 | 462.5ms | 533.9ms | 533.9ms |
| うち再開 | 10 | 557.35ms | 595.9ms | 595.9ms |
| うちシーク | 10 | 500.1ms | 572.2ms | 572.2ms |

- 最初の同期後、約242秒間、約200msごとに6画面で `currentTime` を取得。`performance.timeOrigin + performance.now()` と再生速度で同じ瞬間に換算した。取得不能は0回で、全標本が250ms以内だった。
- ホストのクリックまたは位置決定からゲスト5人の `playing`、`pause`、`seeked` イベントまでを記録した。初回再生459.5ms、再放送511.3msを含め、全操作で最後の1人まで1秒以内だった。p95は昇順の95%点を切り上げた順位を使う。
- 通し再生で合計88,560フレーム中171フレームが落ちた（0.19%）。各画面で音声を有効にし、音声のデコード量は最も少ない画面で7,945,569 bytesだった。スピーカー出力と映像の物理的な遅れは測っていない。
- Linux版FirefoxとWebKitでも6画面の機能試験が通った。WebKitはモバイル相当の表示とタッチ操作も確認した。音声出力と実機上の挙動は別途確認が必要。
- CPUを2コアに制限し、同じ端末で複数のフルHD再生と3D表示を並行実行すると、初回同期の12秒以内に500msに収まらない場合があった。低速なデコードの途中で自動シークを繰り返さないようにし、同じ2コアで3Dと分けた場合の成功を確認した。CIでは3D等の試験完了後に6画面の同期を検査する。補正後は物理2コアで6画面の試験に成功した。1物理コアの2スレッドに6画面を集中させた高負荷試験では、途中参加や復帰後に12秒以内に揃わない場合があった。
- `apps/records-web` の通常のPlaywrightで途中参加・ホスト退出・再接続・別室・全員退出・通信断・バッファ待ち・個人設定・アクセス拒否を検査する。SDKの代替応答はテスト側にだけ置く。DynamoDB Localで同時入室・退出・条件更新を別に確認する。
- 長い性能測定は `ACTIVITY_RESULTS` に測定用の出力先を指定し、`ACTIVITY_BENCHMARK=1 pnpm exec playwright test e2e/activity-measure.spec.ts --workers=1 --trace=off` で実行する。実ユーザーの認証・セッションを記録しない。実機では通話への参加、起動、同室への合流、音声、字幕、途中参加、シーク、再接続、ホスト移譲、回線切替を各環境で確認する。

## 月額の増分

2027年1月1日確認の[AWSの従量料金](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/price-changes.html)を使用する。
東京リージョン、日本からの配信、USD・税別で試算した。初回の本編は既存オブジェクトを使うため動画の追加保管は不要。
将来の新作は本編と同じ平均ビットレートで20分、1本0.501GB、字幕・画像等を0.0005GBと見積もる。
毎月4本を週ごとに追加し、各回で初回6人、再放送6人、単独でのアーカイブ再生2回の計56視聴、16室とする。
追加取得10%、起動時資産3MB/人、API応答1.5kB/回を含め約31.29GB。視聴中は420msごとの取得160,048回に、認証を含む入室と退出の計112回、1室10回の操作を加える。

| 項目 | 計算の前提 | 初月 | 12か月目 |
|---|---|---:|---:|
| CloudFront転送 | 0.114ドル/GB | 3.567 | 3.567 |
| CloudFrontリクエスト等 | HTTPS 0.012ドル/万件、POST 160,320件とオリジンへ1kB/件、静的GET 1,680件とFunction | 0.204 | 0.204 |
| HTTP API | 1.29ドル/100万件 | 0.207 | 0.207 |
| Lambda | ARM 1GB、通常12ms、Discord再照合等は追加約400ms、コールド起動16回各1秒 | 0.083 | 0.083 |
| DynamoDB | 強い整合性で各1読込単位、約4,480件の再照合と操作・入退室は各2書込単位 | 0.030 | 0.030 |
| CloudWatch Logs | 合計1kB/件、取込0.76ドル/GB、90日分を0.033ドル/GB月で計上 | 0.138 | 0.138 |
| S3 GET・PUT | 全GETがオリジンに届く場合 | 0.001未満 | 0.001未満 |
| S3 Standard | 0.025ドル/GB月、平均2.5本から46.5本へ。12か月末は48本、約24.1GB | 0.031 | 0.583 |
| **無料枠を引く前** | 各行の丸め前の合計 | **4.26** | **4.81** |
| **無料枠に余裕がある場合** | POSTとオリジン転送、HTTP API、DynamoDB、S3を課金対象として残す | **0.47** | **1.02** |

[CloudFront](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/)の転送1TB、HTTPS等1,000万件、Functions 200万回、
[Lambda](https://aws.amazon.com/lambda/pricing/)の100万回・40万GB秒、[CloudWatch](https://aws.amazon.com/cloudwatch/pricing/)のログ5GBの残量によって変わる。
プロキシPOSTのリクエスト料金にも無料枠が適用されればさらに約0.19ドル下がり、初月約0.28ドル、12か月目約0.83ドルとなる。
参考として、新作を音声込み1.6Mbpsにした場合は同じ20分で約240MB、月間転送量は約15.2GBとなる。
転送量が無料枠内なら、画質変更で減る主な費用は保管料で、初月約0.016ドル、12か月目約0.30ドル。既存の動画は再変換しない。
WebSocketは使わないため0ドル。比較用の東京単価は100万接続分あたり0.315ドル（想定1,120分）、100万メッセージあたり1.26ドル。
動画生成、既存の固定費、過去バージョンの重複保存、異常時の再試行、バックアップの微小な増分を除く。配信後は実際のエッジ地域、取得回数、課金時間、ログ量、S3の世代数を確認する。

## 公開と停止の手順

1. [GitHub・CI/CD](15_GitHub・CI-CD詳細設計.md)に従い、必須CI・CodeQL・セキュリティ検査を通す。マージした同一SHAでRecords Release、Core Releaseの順に配信する。通常の承認、変更セット、イメージとSBOM・VEXの照合を行う。
2. [本番入口](https://shittim.pitekusu.dev/activity/)の3通りのURLとビルド成果物、埋込制限、通常Webの拒否ヘッダー、公開情報、動画・字幕・ポスターの種類、Range 206、先頭バイトを照合する。`/activity/api/state` への空のJSONは400、存在しない正しい形式のセッションは401で、いずれも保存不可。後者はSSM・番組・テーブルの読み出しを通り、投稿やセッション作成を伴わない。
3. 司会の既存アプリ・対象サーバーのコマンドを読み出し、`/shittim` を保ったまま `/tv` を確認する。常駐しない実行環境で同期前なら、対象Guildで個別に作成して読み直す。種類は `CHAT_INPUT`（1）、名前は `tv`、引数なし。次の通常起動から既存のGuild同期対象になる。
4. 上記が成功してから[Developer Portal](https://discord.com/developers/applications)で「シッテムの箱」を選び、下表を設定する。変更前後で対象アプリ、既存の認証・公開設定を照合する。
5. 有効化直後に[グローバルのEntry Point](https://docs.discord.com/developers/activities/development-guides/user-actions)を再取得する。自動作成される `Launch`（type 4）の既定のhandler 2はDiscordが起動とメッセージ投稿を行う。一般利用の前にこのコマンドだけを `APP_HANDLER`（1）へ変更し、下表の値で読み返す。Guildコマンドの一括更新や別のEntry Pointの追加を避ける。
6. Discordプロキシ経由の `/`・`/assets/…`・`/api/state` を確認する。Rangeの先頭・途中・末尾、Content-Rangeと総サイズ、MIME、再取得時のキャッシュ、シーク、字幕の読み込みを記録する。実際のVCで本人がメインチャットで `/tv` を実行し、公開招待が1件であること、本人と同じ通話の別の人が「参加」で追加投稿なく開けることを確認する。VCチャットの `/tv`、アプリランチャーからの起動、再生・参加と退出、許可外からの拒否を確認する。利用者アカウントの自動操作や試験目的の投稿は行わない。

| 設定 | 値 |
|---|---|
| [URL Mappings](https://docs.discord.com/developers/activities/development-guides/local-development#url-mapping) | Root Prefix `/` → Target `shittim.pitekusu.dev/activity`。HTTPSのホストとパスを指定する。議事録サイト全体や別オリジンへの追加マッピングは不要 |
| Activities | 有効。Web（デスクトップ・ブラウザー）、iOS、Androidを対象にする。Proxy Authenticationは無効 |
| OAuth2 | `identify` のみ。既存の登録済みリダイレクトURIを維持。埋込用のコード交換ではリダイレクトを使わない |
| Entry Point | `type=4`、`handler=1`、`contexts=[0]`（Guild）、`integration_types=[0]`（Guild Install）。対象サーバーと起動元を受付と入室時に、通話への参加は入室時・操作時・継続中に照合 |
| 公開範囲 | Discoveryは無効のまま。ディレクトリ掲載、収益化、トークン再発行、追加の特権Intentは不要 |

[年齢確認](https://support-dev.discord.com/hc/en-us/articles/38338398970263-Age-Assurance-What-Developers-Need-to-Know)の対象はAge Gate有効時やADULT区分等で変わる。
配信前に作品とアプリの年齢区分を照合する。制限を迂回したり、自前で生年月日・身分証を取得したりしない。公開・対象地域・内容が変わる際に[開発者規約](https://support-dev.discord.com/hc/en-us/articles/8562894815383-Discord-Developer-Terms-of-Service)と[ポリシー](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy)を再確認する。

### コマンドを登録する

AWSの本番SSOと、既存の運用ツールと同じ環境変数 `SHITTIM_EXPECTED_AWS_ACCOUNT_ID` を使う。
`uv run --frozen python -m tools.register_discord_activity` は参照のみ。`--apply` を末尾に付けると、未登録のGuild用 `/tv` と、有効化済みの場合は既定の `Launch` の上記3項目だけを反映して読み直す。
`entry` が `activities_disabled` の間は有効化されていない。Portalで有効化したら、一般利用の前に参照・適用の順で実行し、両項目の `ok` を確認する。
既存の定義が競合する場合は上書きしない。失敗後はまず参照だけで現状を確認し、原因調査の前に適用を繰り返さない。

### Activityだけを停止・復元する

- 入室と認証をまとめた版では `POST /activity/api/token` を廃止した。Records配信の削除防止を維持するため経路と上限（3/10）は残し、旧画面からのリクエストにはコードを交換せず410を返す。切り替え前に開いた画面で再入室できないときは、Activityを閉じて同じ招待から開き直す。既存の視聴用の鍵は引き続き使える。この変更を戻す場合は視聴用HTML・API・ルート定義を一緒に戻してRecordsを配信する。
- まずPortalでActivitiesを無効化し、Entry Pointの状態を読み直す。無効中はDiscordで起動できない。視聴APIはDiscordの有効フラグを最長30秒だけ再利用し、入室と再照合時に無効なアプリを拒否する。新規起動の停止後、既存室の照合失敗・失効を確認する。緊急時に既存室も止める場合は専用Lambdaの予約同時実行を0にし、再開時に8へ戻す。
- 入口の問題はS3の `activity/index.html` の直前の正常版を復元し、3経路を無効化する。初回公開で前版がなければ配信処理の静的な準備中HTMLを使う。ハッシュ付き動画や共有アセットを削除しない。
- APIの問題は対応する番組版と専用Lambdaの `live` の前版を照合して戻す。クライアントシークレットを必要とする旧版に戻す場合は専用ロールのSSM許可も同時に戻す。初版や構成変更は該当差分だけを取り消すPRから同じゲートで再配信する。招待の取り消しはCoreの受付を戻し、必要なら対象の投稿だけを管理者が削除する。テーブル全体を復元しない。長期撤去時はGuild同期の定義を取り除いた後に対象の `/tv` だけを削除し、必要に応じて今回のマッピングを外す。
- 変更後は通常Web、`/arona`、`/arona?movie=opening`、既存の受付とログインを照合する。失敗時はログ・実際の反映状態・後片付けを照合し、原因を直してから再試行する。

## 制作側からの受け渡しと次の放送

現在の公開契約は `services/records/src/shittim_records/assets/activity.json` と `Episode`。表示コードに番組名やファイル名を持たせない。
制作側は権利・内容・年齢区分を確認のうえ、最終版MP4、WebVTT、WebPを先に用意する。
新しい番組はWebの `public/assets/` に上書きしないファイル名で3点を置き、JSONを差し替える。初回は既存のVite出力を使う。
ビルド時と配信時に実体を照合し、映像の尺、字幕同期、映像とポスターの内容を確認して公開する。配信中の番組を変更する際は終了を待つ。参加中に版が一致しなくなったら410で開き直しを求める。

| 項目 | 意味 |
|---|---|
| `episodeId`、`version` | 小文字英数字・ハイフンの不変IDと1以上の整数の版。差し替え時は版を上げる |
| `title`、`description` | 題名と番組の説明。各80・160文字以内 |
| `videoObjectKey`、`subtitleObjectKey`、`posterObjectKey` | `assets/` 直下の名前。拡張子は順に `.mp4`、`.vtt`、`.webp`。外部URLを許さない |
| `durationMs`、`contentType`、`checksum` | 1〜1,200,000ms、`video/mp4`、本編のSHA-256の小文字16進表記 |
| `publishedAt`、`status` | タイムゾーン付きの公開時刻と `PUBLISHED`。公開済みの素材だけを配信する |

将来、制作側は承認済みの議題選定と生成を経て、同じ形式の新しいオブジェクトと番組情報をS3へ順に登録できる。
番組表は `episodeId`、`version`、`scheduledAt`、放送モードを持つ別のデータとして管理し、Activityの退出・失効とは独立させる。
`PREMIERE` は開始時刻からの経過、`LINEAR` は番組表上の放送区間とサーバー時刻から、無人でも現在の番組と位置を決められる。
終了後の `ARCHIVE` は公開済みの版を選択し、番組の選択と視聴室を分ける。放送の通知にはDiscordの許可された方法を使い、起動は参加者の操作に委ねる。
初版の対象は `WATCH_PARTY`。自動制作・予約・通知や連続放送の処理と専用リソースは追加しない。

## 公式資料確認記録

| 確認日 | 対象 | 公式資料 | 反映 |
|---|---|---|---|
| 2027-01-02 | 入室時の本人確認 | [OAuth2](https://docs.discord.com/developers/topics/oauth2#get-current-authorization-information)・[SDK](https://docs.discord.com/developers/developer-tools/embedded-app-sdk#authorize)・[インスタンス](https://docs.discord.com/developers/resources/application#get-application-activity-instance) | 現在の認可情報と参加者の照合、Discordトークンをサーバー内で扱う方式 |
| 2027-01-01 | Activity | [概要](https://docs.discord.com/developers/activities/overview)・[仕組み](https://docs.discord.com/developers/activities/how-activities-work)・[初回構築](https://docs.discord.com/developers/activities/building-an-activity) | 埋込と認可、プロキシ、起動と参加 |
| 2027-01-01 | コマンド | [アプリコマンド](https://docs.discord.com/developers/interactions/application-commands#entry-point-commands)・[初回応答](https://docs.discord.com/developers/interactions/receiving-and-responding) | 起動用コマンドとGuildコマンドの分離、初回応答の期限 |
| 2027-01-01 | 認証・参加・通信 | [SDK](https://docs.discord.com/developers/developer-tools/embedded-app-sdk)・[参加者](https://docs.discord.com/developers/activities/development-guides/multiplayer-experience)・[通信](https://docs.discord.com/developers/activities/development-guides/networking) | 本人照合、インスタンス別の同期、相対URL |
