---
aliases: [アロプラ安倍ちゃんねる, Discord Activity, 同期視聴]
tags: [project, shittim-chest, discord, records]
status: current
created: 2027-01-01
updated: 2027-01-03
---

# Discord同期視聴設計

[文書索引](00_シッテムの箱_ドキュメント索引.md) ／ [Discord受付](11_Discord詳細設計.md) ／ [議事録と動画](24_シッテムの箱%20議事録設計.md) ／ [配信](15_GitHub・CI-CD詳細設計.md)

## 参加する人の操作

アロプラ安倍ちゃんねるは、指定サーバーで番組表の時刻に合わせて流れる放送と、各自で選べるアーカイブを提供する。
最初のアーカイブはクリスマス特別編「枕元に置けないプレゼント」。第1回は新春特番「三段重と三つの約束」。

| いつ | メインチャットと視聴画面 |
|---|---|
| 普段 | メインチャットで `/tv` を実行すると、本人の画面で開く。通話への参加は不要。番組表への登録前は次の土曜の放送予定日時を表示し、登録後は番組表の日時と番組名を表示する |
| 30分前 | 待機画面を次の番組のサムネイルに切り替える。放送日時と番組名は画像の下に表示する。画面を開いたままでも切り替わり、チャットには投稿しない |
| 3分前 | シッテムの箱がメインチャットに放送日時、題名、サムネイルと「参加」を1件投稿する。各自がボタンを押せば開ける。すでに待機中の人はそのまま待つ |
| 放送中 | 開始時刻に自動再生する。途中から入っても、別のActivityから開いても同じ場面になる。視聴者は開始、停止、シークを操作できない |
| 終了後 | 終了時刻から5分間は「ご視聴ありがとうございました」と表示し、次回の案内へ戻る。Botは同じ投稿からボタンを外し、アーカイブの開き方を案内する |
| アーカイブ | 「アーカイブ」からサムネイルを選ぶ。再生・一時停止・シーク・再視聴はその画面だけに反映する。放送が始まっても見ているアーカイブを中断しない。「放送中の番組へ」で現在の場面へ移る |

`/tv` は案内を投稿しない。「参加」も追加の招待を送らない。Discordの利用中表示や初回の認可確認はDiscord側の機能。
通話のチャットとアプリランチャーも使える。通話から開く場合だけ、起動元と同じ通話への参加が必要。
アプリは通話を移動させず、音声やカメラを取得しない。

## 画面と動画

[共通デザインシステム](30_共通デザインシステム.md)の紺色の帯、円形のS、LINE Seed JP、生成りの主ボタンを使う。
待機中は昼の教室、終了後は夕暮れの教室を表示する。実際のスタジオを参考に生成した背景と、本編の3人の高精細モデルを合成した1920×1080のWebPを使う。
アロナとプラナの髪や服は、本編のオープニングと同じセル画調。3Dビューアでも高精細・軽量とも同じ処理を使う。
待機時は黒板の右にアロナ、安倍、プラナの順で均等に並ぶ。終了時はアロナとプラナが手を振り、中央の安倍が片足を上げて両手でピースをする。
黒板には番組表の次の放送を優先して表示する。次の番組が未登録の間は、2027年1月9日から毎週土曜22時30分の定期枠をサーバー時刻から求め、「次回放送予定」と日時だけを表示する。定期枠の表示では予約・告知・再生は行わない。
画面を開くたびに画像生成を行わず、待機中に3Dモデルや動画を取得しない。
次の放送開始時刻の30分前からは、サーバー時刻を基準に番組表の `posterObjectKey` が示す画像を全体が見えるように表示する。画像を取得できないときは教室の黒板に戻す。前の放送の終了表示とアーカイブの再生を優先する。
放送中は16:9を保ち、進み具合、放送中の表示、音量、字幕、全画面操作を備える。上下の操作部は再生中の無操作が2.6秒続くと隠れ、タップやキーボードで戻る。
放送冒頭の表紙ではタイトルとクレジットが読めるよう、操作部を隠した状態から始める。途中参加時は操作部を表示する。
音声付きでの自動再生が拒否された場合は消音で開始し、「音を出す」を案内する。消音での開始も拒否された場合や映像エラーでは、映像を読み直して現在の放送位置へ戻す。
[モバイルの安全領域](https://docs.discord.com/developers/activities/development-guides/mobile)と横画面、縮小表示、動きの軽減を考慮する。
`playsInline` と[自動再生拒否時の操作](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay)を用意し、字幕は WebVTT のテキストだけを表示する。
縦長の画面で映像の下に200px以上の余白があれば、その余白に字幕を出す。小さいウィンドウでは操作部と端末のセーフエリアを避けて映像に重ねる。

| クリスマス特別編 | 既存の公開オブジェクト | 確認値 |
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
クリスマス特別編は再圧縮しない。第1回以降の非公開番組は次の手順で配信する。

### アクティビティ専用の番組

第1回「三段重と三つの約束」は2027年1月3日21時から。20時57分に案内し、21時ちょうどに表紙を出す。21時00分04秒にOPを再生し、21時18分58秒に同じ案内を終了表示へ更新する。終了と同時に18分54秒のアーカイブへ追加し、放送画面では21時23分58秒までお礼を表示する。番組表に毎週の予約は入れない。

番組枠の `leadInMs` は専用配信で表紙を映す時間（省略時0、最大4秒）。表紙を含めて20分以内とする。案内時刻・待機画面・参加ボタンの開始は `scheduledAt` を基準にする。初回放送の映像・字幕はこの時刻まで取得できない。放送中は `live.startsAt` に本編の開始時刻を返し、プレイヤーはその時刻まで表紙を保って映像を読み込む。終了、同じ案内の更新、アーカイブ解禁はこの本編開始時刻に動画の長さを足した時刻でそろえる。アーカイブは表紙待ちを挟まない。

1. 台本、議事録の本文、添付の原画、声や3Dモデルの素材は配布用のリポジトリへ入れない。添付を紹介する際は使う箇所を切り出し、名前・アイコン・投稿者の識別子などが残っていないか、読める大きさかを確認する。実在人物の発言・行動と混同しないための注記と音声のクレジットも確認する。
2. 完成版を1920×1080・60fpsのH.264 High Level 4.2とAAC-LCステレオの断片化MP4へ変換する。2秒ごとに独立して復号できる120フレームの区間を作る。最後は端数を許す。時刻、抜け、音声のずれ、字幕、総尺、区間ごとの先頭と大きさを検査する。案内に使うポスターだけを公開用のWebPにする。
3. 本編と日本語WebVTTは既存の非公開メディアバケットの `activity-media/` 以下へ、各ファイルのSHA-256と拡張子で保存する。上書きを防ぐ条件を付け、サイズ、チェックサム、型、区間を確認する。Webの配布先、添付の保管先とは分ける。番組を修正するときは新しい版とファイル名にする。
4. [番組表](#制作側からの受け渡しと次の放送)には版、時刻、動画・字幕・ポスターのキー、動画のSHA-256と `fragmentSizes` を記載する。先頭は初期化部分、以降は放送順のバイト数。計601個以内、1個3,500,000バイト以下とし、Base64化した後も[同期Lambdaの応答上限](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)に収める。字幕は256,000バイト以下とする。初回放送前に `archives` へ加えない。
5. 視聴APIの `POST media` は `instanceId`、視聴用の鍵、回と版を表す `edition`、初期化用の `init`、字幕の `captions` または0始まりの区間番号を表す `part` だけを受け取る。番組表と同じ時計、入室確認、失効処理を使う。初放送前は取得不可。放送中は先読みを放送位置の24秒先から始まる区間までとし、字幕は選択時に一括取得する。放送済みの回はどの区間でも取得できる。
6. サーバーが[取得範囲](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html)を計算する。動画の総量、取得位置、受信量、MP4ボックスの種類、字幕の先頭とハッシュを照合する。保存先、署名付きURL、視聴用の鍵をメディアURLに含めない。認証付きの応答はすべて `private, no-store` とする。
7. プレーヤーは[Media Source Extensions](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API)で現在位置から約12秒先まで読み込む。古い区間やシークで不要になった区間は2秒ごとの映像の区切りに合わせて破棄し、先に始まるAACの余白を残す。途中参加で要求した区間が遅れて放送位置を過ぎた場合、現在位置の映像が届き次第そこから再開する。
8. 区間ごとの取得は初回を含め最大4回。通信が途切れ、番組表の照会にも失敗したら読み込みを中止する。再接続に成功したら、放送はその時点の進行に合わせる。アーカイブは各自が見ていた位置に戻り、一時停止、音量、字幕の選択を保つ。区間の破損などで映像だけ読めない場合は手動で読み直せる。対応デコーダーがない場合はPC版での視聴を案内する。保存済みのバイト列の回収や視聴者の録画を防ぐ仕組みは持たない。

Webのビルド時に配布先の全ファイルのSHA-256を計算し、番組表に載せた非公開の動画・字幕と同じ内容があれば停止する。名前や拡張子を変えたコピーも検出する。再圧縮した動画や抜粋はこの照合では見つからないため、制作物と配布物は保存先から分ける。

## 実装の配置と配信経路

既存の `apps/records-web` で独立した `activity/index.html` をVite+で別ビルドする。
別プロジェクトに分けるとロック・フォント・ライセンス・ビルド検査・Web配信の管理が重なる。
`src/video/playback.ts` の再生・音量・字幕設定を個別視聴と共有し、`src/activity` でSDK接続、同期計算、Reactの表示を分ける。
議事録のルーター・認証情報・初期JavaScriptにはSDKを載せない。Androidアプリの認証・オフライン契約も維持する。

| 配信先 | 配信と制限 |
|---|---|
| `/activity`、末尾 `/`、`/index.html` | 専用CloudFront Functionで同じHTMLへ解決。キャッシュ無効、noindex、カメラ・マイク・位置情報を禁止。埋め込みはDiscordの本番・PTB・Canaryの明示したオリジンだけ |
| `/activity/assets/*` | 単一のファイル名と許可した拡張子を検証し、OAC付きの既存S3 `/assets/*` へ解決。公開済みの特別編と案内ポスターなどをキャッシュ。専用番組の本編・字幕は含めない |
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
  メインチャットとVCの `/tv`、Entry Point、有効な「参加」には本人の画面を開く [LAUNCH_ACTIVITY（12）](https://docs.discord.com/developers/activities/how-activities-work#interaction-response) だけを返す。Entry Pointは [APP_HANDLER（1）](https://docs.discord.com/developers/interactions/application-commands#entry-point-handlers) を維持する。
  「参加」は署名付きのボタン操作（3）。起動元が許可された通常テキストで、同じ司会Botが直接投稿した通常メッセージにそのボタンが含まれることを確認する。受付は開始3分前を含み、終了時刻を含まない。時刻の単位と最長20分の尺を検証し、期限切れと旧版のボタンは本人限定の案内に切り替える。ボタンは番組や再生位置を指定できない。
  [初回応答の期限](https://docs.discord.com/developers/interactions/receiving-and-responding#interaction-response-object)は3秒。専用Lambdaの初期化だけで2.81〜3.53秒かかる例があったため、受付はこの関数やDiscord RESTの応答を待たない。通話先は専用APIで確認する。
  [discord.pyの起動API](https://discordpy.readthedocs.io/en/stable/interactions/api.html#discord.InteractionResponse.launch_activity)はGateway側で使う。同一Interactionに両方から応答しない。
  どの起動応答にも視聴用の鍵を含めない。許可外の起動元には本人だけに案内を返す。BotはVCへ接続せず、討論を起動しない。
- アクティビティは[公式SDK](https://github.com/discord/embedded-app-sdk)で `ready` を待ち、[authorize](https://docs.discord.com/developers/developer-tools/embedded-app-sdk#authorize) を `identify` とPKCE S256で実行する。
  `POST join` が受け取るのは `instanceId`、使い切りの認可コードと検証子の3項目だけ。サーバーから[PKCEでコード交換](https://docs.discord.com/developers/topics/oauth2#pkce)を行う。`client_id`、`grant_type`、`code`、`code_verifier` のみを送り、通常Webのクライアントシークレットとリダイレクト先は使わない。
  [RFC 6749 §5.1](https://www.rfc-editor.org/rfc/rfc6749#section-5.1)に従い `Bearer` の大文字と小文字を区別しない。交換応答の任意項目 `scope` の文字列全体との比較は、本人確認を許可した人も拒否する場合があった。毎回、発行されたアクセストークンで[現在の認可情報](https://docs.discord.com/developers/topics/oauth2#get-current-authorization-information)を取得する。アプリの一致、本人のID、`scopes` 配列に `identify` が含まれることをすべて必須とし、ほかの権限は使わない。
  [インスタンスの識別子](https://docs.discord.com/developers/activities/development-guides/multiplayer-experience#using-instanceid)はSDKの構築時から参照できる。権限付きのクライアント操作やイベント購読を行わないため、`authenticate` でDiscordのトークンを画面へ渡す必要はない。認可情報の取得以外にアクセストークンを使わず、更新トークンも含めサーバーの処理内で破棄する。
  初期化と参加照合を含む入室通信は最大15秒待つ。再接続や視聴用の鍵の期限切れでは新しい検証子と認可コードを用いる。
  認証が拒否された場合のログは固定の原因区分とHTTP状態に限る。Discordのエラー本文や識別子、認可情報は残さない。画面では認証の拒否（`auth`）、通話不在や不一致（`voice`）、それ以外の参加拒否を区別する。
- サーバーは有効フラグ、[Activity Instance](https://docs.discord.com/developers/resources/application#get-application-activity-instance)のアプリ・インスタンス・場所（`gc`）・対象Guild・本人の参加を照合する。
  Botが取得するチャンネル種別は最大60秒再利用する。許可された通常テキストなら、通話に関するAPIは呼び出さない。通常VCなら [Voice State](https://docs.discord.com/developers/resources/voice#get-user-voice-state) で本人がその通話にいることを再照合する。VCからの起動時だけBotにそのチャンネルの閲覧・接続権限が必要。
  DM、他サーバー、許可外のテキスト、参加していない人、偽装した入力を拒否する。
- [Proxy Authentication](https://docs.discord.com/developers/activities/development-guides/multiplayer-experience)はベータのため使用しない。公式OAuthとBotのREST照合ならプロキシの署名ヘッダーの転送や専用鍵の管理が不要で、VCと現在の参加状態も確認できる。
  アプリ認証やプロキシ到達だけでは同期の権限を付与しない。Discordの認可情報はメモリ内で扱う。議事録のCookie、モバイルの認証情報、ブラウザーの永続ストレージを使わない。
- `POST state` は番組表と時刻の取得、`POST leave` は自分の接続の失効に限る。JSONは2,048文字以内。未定義フィールド・重複キー・型の不一致を拒否する。API Gatewayの秒間上限／バーストは `state` 120/60、`join` 3/10、`leave` は既定の10/20。
  旧 `POST control` と `POST token` は経路の削除防止を維持し、有効な形式のリクエストにも副作用なしで410を返す。再生位置を変えるAPIはない。
- 視聴APIのロールは既存のSSMのOAuth設定、司会Botのトークン、版を指定したRuntime設定とSessionテーブルの `ACTIVITY#*` への GetItem、PutItem、DeleteItem を使う。S3は番組表から検証した非公開の動画・字幕の個別オブジェクトへのGetObjectに限る。受付Lambdaは視聴APIやBotのトークンを必要としない。APIログはリクエストID・経路・結果・所要時間・応答サイズに限定する。
  [規約](https://shittim.pitekusu.dev/terms)、[ポリシー](https://shittim.pitekusu.dev/privacy-policy)と[削除窓口](https://shittim.pitekusu.dev/data-deletion)を維持する。
  個人の視聴履歴は作らず、通話内容を取得しない。参加情報をAIへ送らない。処理ログの保持は90日、バックアップは最長35日分。Discord側の利用中表示・履歴の公開範囲は本人の設定にも依存する。
- `POST media` の秒間上限／バーストは24/24。ActivityのCSPだけに映像用の `media-src 'self' blob:` を設定する。Web側の認証や許可先を変更しない。WebKitで字幕ファイルのBlob URLを読み込めなかったため、専用番組のWebVTTは時刻順の重複しないプレーンテキストに限定し、[TextTrack](https://developer.mozilla.org/en-US/docs/Web/API/TextTrack/addCue)に登録して同期する。

## 同期と退出

- 放送の位置は `min(総時間, max(0, サーバー現在時刻 − 放送開始時刻))`。開始時刻を含み終了時刻を含まない。無人でも放送が進む。最初の参加者に権限を割り当てず、退出・再接続・別のインスタンスからの起動で番組や位置は変わらない。
- 画面はサーバー時刻、処理時間、端末での往復時間を使う。往復から処理時間を引いた半分を片道と見積もり、直近10件で遅延が最も小さい標本を採用する。単調増加時計で補間し、復帰時に再推定する。
- 次の照会は放送中3秒、待機中8秒を上限とし、開始・終了・お礼表示終了の境界で早める。通信を重ねず、復帰の通知が通信中に来たら次の取得を繰り上げる。視聴中の終了判定は端末でも行い、次の応答を待たずに映像を閉じる。
- 放送中は250msごとに補正する。ずれが80ms未満なら等速、360ms以下なら最大±3.5%の速度補正、超過時は現在の位置へシークする。復帰時の許容差は45ms。自動シークの完了後1.5秒は次の補正シークを控える。遅れを取り戻す場合は直前の待ち時間を最大360msかつ残りの半分まで加算する。
- 各接続は32バイトの乱数から作った鍵をメモリに持つ。SessionテーブルのPKは `ACTIVITY#` とインスタンス・鍵から求めたダイジェスト、SKは `BROADCAST#1`。本人の照合用ダイジェスト、確認時刻、期限だけを保持する。視聴した回、再生位置、氏名や通話先を記録しない。
- 確認から15秒以上経った取得で参加を再照合する。更新は条件付きで行い、退出後の接続を復活させない。最後の確認から45秒または入室から1時間の早い方で無効とし、[DynamoDB TTL](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)の物理削除を待たない。退出時は自分の鍵に対応する行だけを削除する。
- 通信失敗中は映像を止め、再試行の待ち時間を最長8秒まで延ばす。Discordから示された待ち時間を守る。期限切れは新しい認可で再確認し、長時間接続できない場合は再接続を案内する。アーカイブの一時停止とシークは端末内で完結する。

### 通信方式の比較

| 候補 | 同期と復帰 | 費用と権限 |
|---|---|---|
| 採用したHTTP API | 番組表とサーバー時刻を読み、復帰時に取り直す。放送中6人で状態確認は約2回/秒、専用番組では映像の取得が約3回/秒加わる | 既存のHTTP API、CloudFront、DynamoDBと視聴Lambdaを共有 |
| WebSocket | 視聴者の操作を配信する必要がない。再接続時は番組表が必要 | 接続登録、送信権限、失効処理と接続時間の費用が増える |
| SSE・長時間のHTTP待機 | プロキシ経由での切断やバッファリングの検証が必要 | Lambdaの待機時間と同時実行枠を消費する |

同時に起動する人数が増える場合は、視聴APIの予約同時実行数8、Discordの制限と入室時の遅延を再測定する。常駐サービスと専用の動画サーバーは追加しない。

## 放送案内の送信と参加

1. 番組表からUTCの起動候補を作り、[EventBridge Schedulerの分単位の精度](https://docs.aws.amazon.com/scheduler/latest/UserGuide/schedule-types.html)を見込んで、開始4分前の分と終了の1分前の分に専用Lambdaを起動する。放送予定が空なら無効にする。複数日程の組合せや年の違いで余分な起動があっても、[予定時刻](https://docs.aws.amazon.com/scheduler/latest/UserGuide/managing-schedule-context-attributes.html)と公開済みの番組表を照合し、該当しなければSSMやDiscordを呼ばない。
2. 対象アカウントと[専用スケジュールグループ](https://docs.aws.amazon.com/scheduler/latest/UserGuide/cross-service-confused-deputy-prevention.html)に限定したロールが案内Lambdaだけを起動する。案内LambdaはRuntime設定・司会トークンと、Sessionテーブルの `TV#ANNOUNCEMENTS` 区画に限って読み書きする。既存の `farewell_channel_id` が許可済みの通常テキストであり、投稿者が司会アプリと一致することを確認する。送信先や文面をイベントから受け取らない。
3. 開始3分前まで待ち、放送開始時刻単位の条件付き書込で送信を予約する。メンションを無効にし、公開済みのサムネイルを画像として埋め込む。本文・投稿先等の指紋と [nonce・enforce_nonce](https://docs.discord.com/developers/resources/message#create-message) を使う。投稿直後に実際のメッセージを照合する。
4. 配信遅延や障害のため秒単位の到着は保証しない。新規投稿は開始3分前から1分間に限る。明示的な[429](https://docs.discord.com/developers/topics/rate-limits#exceeding-a-rate-limit)は残り時間に余裕がある場合だけ、指示された期間を待ち同じnonceで1回だけ再送する。タイムアウト等で結果が不明なら履歴から該当の投稿を探す。送信を予約済みで投稿を確認できないときは、重複回避のため再投稿しない。
5. 終了時は投稿者、本文、画像、参加ボタン等を確かめて[同じ投稿を編集](https://docs.discord.com/developers/resources/message#edit-message)する。変更結果の照合後にメッセージIDを外す。受領記録のTTLは終了15分後。Schedulerは最大2回、120秒まで再試行し、Lambda非同期呼び出しは最大2回、6分まで受領確認や編集の失敗を再試行する。編集できなくてもボタンの期限はCoreで検証される。
6. 告知が届かない場合でも `/tv` で視聴できる。障害時は管理画面で案内Lambdaと視聴APIを個別に確認し、受領記録と既存投稿を確認してから対処する。配信試験で本物の案内を送信しない。

## 検証方法と測定値

2027年1月2日、Linuxの同一ホストでChromium 161.0.8219.4を起動し、960×640の独立したBrowserContext 6個を2つのインスタンスに分けた。
各画面で公式SDKを読み込み、Discord親フレームのRPC応答・本人確認・保存先をテスト用に置き換えた。
本編MP4、Webの補正処理、Pythonハンドラーと状態遷移は実装を使用した。API片道に順に30、20、30、40、60、80msの遅延を加え、動画はローカルから配信した。
実際のDiscord、モバイル端末、複数台の時計や広域ネットワークの測定は別途必要になる。

| 指標 | 標本数 | 中央値 | p95 | 最大 |
|---|---:|---:|---:|---:|
| 全画面の再生位置の最大値と最小値の差 | 1,149 | 15.45ms | 33.16ms | 46.52ms |
| 各測定時点で番組表の位置から最も離れた画面の絶対誤差 | 1,149 | 79.67ms | 99.73ms | 194.89ms |
| 開始時刻から最初のplayingイベントまで | 6 | 143.5ms | 241ms | 241ms |

- 4分06秒の全編を通し、全画面が自動で終了画面になった。同期後から244秒まで約200msごとに測定し、標本取得中に再生待ちの回は0。各画面の観測時刻の差をその時点の速度で補正した。フレーム数は終了時の要素削除前、約244秒時点で合計87,923枚、うち落ちたのは329枚（0.374%）。全画面で音声デコードを確認した。
- Playwrightで未認証、通話に入らない起動、別の通話からの拒否と復帰、待機からの自動開始、操作不可、遅い参加、切断と再認証、独立したアーカイブ操作、消音自動再生を検証する。終了後の切替は試験用の時刻で前後を確認する。実際の配信予定や投稿を作らない。
- Pythonの契約試験では署名、ボタンの送信者、期限と拒否を検証する。案内の時刻、重複、再試行、履歴照合、終了時の編集はDynamoDB LocalとDiscordの模擬応答で検証する。実際のDiscord上での視聴確認と案内の受信確認は別に記録する。
- `apps/records-web` で `pnpm run build` の後に `pnpm exec playwright test e2e/activity.spec.ts --workers=1` を実行する。全編測定は `ACTIVITY_BENCHMARK=1` と保存先の `ACTIVITY_RESULTS` を指定し、`e2e/activity-measure.spec.ts` を単独で実行する。

### 専用番組の試写

通常は配信前に各コーナーの見せ場を音声付きで短く確認する。動画とWebVTTは作業ディレクトリの外に置き、静的サイトやCIの成果物に含めない。配信ファイルと番組表の対応、公開範囲、開始時刻と終了時刻を確認する。

以下は配信方式や同期処理の変更時、不具合の調査時に使う任意の6画面試験。ローカルで実施し、CIでは実行しない。

1. `ACTIVITY_MEDIA_DIR` に配信用の `<episodeId>.mp4` と `<episodeId>.vtt` を置いたディレクトリの絶対パス、`ACTIVITY_RESULTS` に結果用の空のディレクトリの絶対パスを設定し、両方を環境に渡す。`ACTIVITY_SLOT` は番組表の `schedule` の添字で、先頭なら0。
2. `apps/records-web` でビルドし、`ACTIVITY_BENCHMARK=1 ACTIVITY_SLOT=0 pnpm exec playwright test e2e/activity-measure.spec.ts --project=activity-chromium --workers=1 --trace=off` を実行する。
3. 動画・字幕のSHA-256と全区間のバイト数が一致したときだけ、試験用の時刻から放送する。配信・視聴APIの実装を使い、外部の認証応答・保存先をローカルで代替する。データは試験プロセスの標準入出力とブラウザーのリクエスト差し替えで渡す。Discordへの接続や投稿は行わない。
4. 6画面が放送前に区間を取得せず、放送中に全区間を取得して終了画面へ移ることを検査する。`private-performance.json` で初動、画面間の差と放送時刻との差、再生待ちの回数、デコーダーのコマ落ちを確認する。映像を含むトレース、画面写真、録画は保存しない。

## 月額の増分

2027年1月2日、[AWSの料金表](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/price-changes.html)で東京リージョンと日本のCloudFrontの従量料金を照合した。以下はUSD・税別で、既存システムに追加される利用分の試算。アカウントの実請求額は示していない。
**アクティビティ専用の第1回**

18分54秒を最初から最後まで通して見ると、メディアの取得は1人につき初期化1回、本編567回、字幕を付ける場合はさらに1回。6人全員が字幕を使うと3,414回となり、各回に視聴APIの呼び出し、セッションの読み取りと非公開S3のGETが加わる。番組表の更新、本人確認、初期画面、途中のシークと再取得は別に数える。

- 映像3.95Mbps、音声256kbpsで計算すると1人あたり約596MB。6人で約3.33GiB、[日本向けCloudFront転送](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/)は無料枠適用前で約0.38ドル、S3保管は1本あたり月約0.014ドル。コンテナの付加情報と可変ビットレートで増減する。
- 1回100ms・1GiBと仮定した追加のLambda実行時間は約341GB秒。視聴APIの処理時間、[HTTP APIの課金単位](https://aws.amazon.com/api-gateway/pricing/)、プロキシリクエスト、ログ、利用中の無料枠を含めた実請求は使用量で確認する。映像の区間は認証付きで毎回取得し、CDNのキャッシュヒットによる削減は見込まない。

**参考　クリスマス特別編と同じ公開素材で毎月4本、各20分を追加する場合**

- 1本につき初回6人のほか、同じ回を別の時刻にもう一度放送して6人、各自がアーカイブを開いて計2回の例。月間は放送8回と個別再生8回、延べ56視聴。再放送のために動画を複製しない。再放送の予約も個別の視聴回数も仮定。
- 4分06秒の実ファイルから、20分の本編は約501MBと推定。再取得10%、1視聴の初期資産3MiB、番組表の応答と案内画像を含めた初月は約31.1GB（料金計算は約29.0GiB）。動画の実転送量はキャッシュ、視聴時間、個別のシークで変わる。
- 放送は開始3分前から終了5分後まで、アーカイブは20分視聴。入退室と境界の確認を含め月約23,496件のAPI呼び出し。個別視聴が別の放送と重なる時間はない想定。放送予定がない間に画面を開いたままにすると、1人につき1時間に約450件の状態確認が加わる。
- ビューアは既存のAPI、Lambda、Sessionテーブル、S3とCloudFrontを再利用。1回のPOSTでオリジンへの送信は1KiB、番組表は1KiBに1本あたり560バイトを加える。ログは1KiB、90日保管で試算。APIの通常処理12ms、参加照合の追加400ms、案内は512MiBで1回平均32秒と仮定。実測して補正する。

| 項目 | 算定方法 | 初月 | 12か月目 |
|---|---|---:|---:|
| CloudFront転送 | 日本の配信単価0.114ドル、映像と静的資産、番組表の応答 | 3.305 | 3.367 |
| CloudFrontリクエスト等 | HTTPSの静的GET 1,688件、POST、Functionsとオリジンへの転送 | 0.032 | 0.032 |
| HTTP API | 100万件あたり1.29ドル | 0.030 | 0.030 |
| Lambda | ARM、視聴1GiB、案内512MiB、初期化も含め約3,016GB秒 | 0.045 | 0.045 |
| DynamoDB | 強い整合性の取得、確認と入退室、案内の受領と更新、短期保管 | 0.012 | 0.012 |
| CloudWatch Logs | 取込と保管 | 0.019 | 0.019 |
| EventBridge Scheduler | 8回分の送信と編集、時刻候補の組合せを含め月32回の例 | 0.001未満 | 0.001未満 |
| S3のGETとPUT | 静的素材の全GETがオリジンに届く場合 | 0.001未満 | 0.001未満 |
| S3 Standard | 0.025ドル/GB月、平均2.5本から46.5本へ。12か月末は48本、約22.4GiB | 0.029 | 0.543 |
| **無料枠適用前** | 丸め前の合計 | **3.47** | **4.05** |
| **無料枠に余裕がある場合** | POST、オリジンへの転送、HTTP API、DynamoDB、S3の増分 | **0.10** | **0.62** |

[AWSのCloudFront無料枠](https://aws.amazon.com/cloudfront/faqs/)は月1TB、通常のリクエスト1,000万件、Functions 200万回。プロキシリクエストとオリジンへの転送は対象外。
[Lambda](https://aws.amazon.com/lambda/pricing/)の月100万回と40万GB秒、[CloudWatch Logs](https://aws.amazon.com/cloudwatch/pricing/)の5GB、[Scheduler](https://aws.amazon.com/eventbridge/pricing/)の1,400万回も、ほかの用途でどれだけ使っているかで変わる。
料金計算ツールで丸められる少額の項目も、上表では料金表の単価から積算している。WebSocket、常駐サーバーは使わない。番組の制作費、既存固定費、過去の版の保持、障害時の再試行は含まない。
音声込み1.6Mbpsの新作なら20分で約240MB。動画転送が無料枠内なら画質変更で減る主な費用は保管料で、初月約0.015ドル、12か月目約0.28ドル。既存の本編は再変換しない。

## 公開と停止の手順

1. [GitHub・CI/CD](15_GitHub・CI-CD詳細設計.md)に従い、必須CI・CodeQL・セキュリティ検査を通す。番組表、視聴APIとWebだけを更新するときはRecords Releaseを実行する。Core側も更新するときは、Records Releaseが成功した同一SHAでCore Releaseを続ける。対象に応じて通常の承認、変更セット、イメージとSBOM・VEXの照合を行う。
2. [本番入口](https://shittim.pitekusu.dev/activity/)の3通りのURLとビルド成果物、埋込制限、通常Webの拒否ヘッダー、公開素材の種類、Range 206、先頭バイトを照合する。非公開の動画と字幕は静的配布に含まれず、Activityの静的パスで404になることを確かめる。`/activity/api/state` への空のJSONは400、存在しない正しい形式のセッションでは状態とメディアの両方が401で、いずれも保存不可。旧経路が410を返すことも確かめる。未知セッションの試験はSSM・番組・テーブルの読み出しを通り、投稿やセッション作成を伴わない。
3. 司会の既存アプリ・対象サーバーのコマンドを読み出し、`/shittim` を保ったまま `/tv` を確認する。常駐しない実行環境で同期前なら、対象Guildで個別に作成して読み直す。種類は `CHAT_INPUT`（1）、名前は `tv`、引数なし。次の通常起動から既存のGuild同期対象になる。
4. 上記が成功してから[Developer Portal](https://discord.com/developers/applications)で「シッテムの箱」を選び、下表を設定する。変更前後で対象アプリ、既存の認証・公開設定を照合する。
5. 有効化直後に[グローバルのEntry Point](https://docs.discord.com/developers/activities/development-guides/user-actions)を再取得する。自動作成される `Launch`（type 4）の既定のhandler 2はDiscordが起動とメッセージ投稿を行う。一般利用の前にこのコマンドだけを `APP_HANDLER`（1）へ変更し、下表の値で読み返す。Guildコマンドの一括更新や別のEntry Pointの追加を避ける。
6. Discordプロキシ経由の `/`・`/assets/…`・`/api/state` を確認する。Rangeの先頭・途中・末尾、Content-Rangeと総サイズ、MIME、再取得時のキャッシュ、シーク、字幕の読み込みを記録する。
7. 実機では、通話に入らずにメインチャットから `/tv` を実行し、本人の画面が追加投稿なしで開くことを確かめる。アーカイブ、VCからの起動、許可外の拒否も確認する。実際の放送時に案内が1件だけ届くこと、別の人が「参加」で開けること、途中参加と終了後の更新を確認する。利用者アカウントの自動操作や試験目的の投稿は行わない。

| 設定 | 値 |
|---|---|
| [URL Mappings](https://docs.discord.com/developers/activities/development-guides/local-development#url-mapping) | Root Prefix `/` → Target `shittim.pitekusu.dev/activity`。HTTPSのホストとパスを指定する。議事録サイト全体や別オリジンへの追加マッピングは不要 |
| Activities | 有効。Web（デスクトップ・ブラウザー）、iOS、Androidを対象にする。Proxy Authenticationは無効 |
| OAuth2 | `identify` のみ。既存の登録済みリダイレクトURIを維持。埋込用のコード交換ではリダイレクトを使わない |
| Entry Point | `type=4`、`handler=1`、`contexts=[0]`（Guild）、`integration_types=[0]`（Guild Install）。対象サーバーと起動元を受付と入室時に、VC起動時の通話への参加は入室時・継続中に照合 |
| 公開範囲 | Discoveryは無効のまま。ディレクトリ掲載、収益化、トークン再発行、追加の特権Intentは不要 |

[年齢確認](https://support-dev.discord.com/hc/en-us/articles/38338398970263-Age-Assurance-What-Developers-Need-to-Know)の対象はAge Gate有効時やADULT区分等で変わる。
配信前に作品とアプリの年齢区分を照合する。制限を迂回したり、自前で生年月日・身分証を取得したりしない。公開・対象地域・内容が変わる際に[開発者規約](https://support-dev.discord.com/hc/en-us/articles/8562894815383-Discord-Developer-Terms-of-Service)と[ポリシー](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy)を再確認する。

### コマンドを登録する

AWSの本番SSOと、既存の運用ツールと同じ環境変数 `SHITTIM_EXPECTED_AWS_ACCOUNT_ID` を使う。
`uv run --frozen python -m tools.register_discord_activity` は参照のみ。`--apply` を末尾に付けると、未登録のGuild用 `/tv` と、有効化済みの場合は既定の `Launch` の上記3項目だけを反映して読み直す。
`entry` が `activities_disabled` の間は有効化されていない。Portalで有効化したら、一般利用の前に参照・適用の順で実行し、両項目の `ok` を確認する。
既存の定義が競合する場合は上書きしない。失敗後はまず参照だけで現状を確認し、原因調査の前に適用を繰り返さない。

### Activityだけを停止・復元する

- 案内だけ止める場合はSchedulerを無効化する。すでに実行中・配信済みのイベントと投稿を確認する。無効化で起動済みの関数は止まらない。取り消す回のボタンを残さない。継続する放送も止める場合は番組表を修正し、同じ配信手順で反映する。
- 全体を止める場合は案内を停止し、PortalでActivitiesを無効にしてEntry Pointを読み直す。視聴APIは有効フラグを最長30秒再利用し、入室と再照合で無効なアプリを拒否する。緊急時は専用APIの予約同時実行を0にし、再開時に8へ戻す。
- 入口の問題はS3の `activity/index.html` の直前の正常版を復元し、3経路を無効化する。初回公開で前版がなければ配信処理の静的な準備中HTMLを使う。ハッシュ付き動画や共有アセットを削除しない。
- 互換性のない復元では、案内と新規起動を止め、Web、APIの `live` エイリアス、番組表、Coreの受付の組合せをそろえる。直前の正常な差分に戻すPRで同じゲートを通す。既存の視聴用の鍵は引き継がず、Activityを閉じて `/tv` から開き直す。セッションテーブル全体を復元しない。長期撤去時はGuild同期の定義と対象の `/tv` を外し、必要に応じてマッピングを外す。
- 変更後は通常Web、`/arona`、`/arona?movie=opening`、既存の受付とログインを照合する。失敗時はログ・実際の反映状態・後片付けを照合し、原因を直してから再試行する。

## 制作側からの受け渡しと次の放送

`services/records/src/shittim_records/assets/activity.json` を視聴API、放送案内、Webの検査、インフラで共有する。各画面のコードには番組名やファイル名を固定しない。

| 配列 | 内容 |
|---|---|
| `episodes` | 公開できる映像と素材の一覧。同一IDと版の組合せは1つだけ |
| `archives` | 個別に掲載する公開済みの回を `episodeId` と `version` で指定。クリスマス特別編を登録済み |
| `schedule` | 同じ2項目に `scheduledAt` を加え、時刻順に並べる。第1回を1件登録し、予定がない場合は空配列 |

**次回の放送を登録する手順**

1. 制作側が権利、内容、年齢区分を確認したMP4、WebVTT、WebPを用意する。[アクティビティ専用の番組](#アクティビティ専用の番組)はMP4とWebVTTを非公開S3に保存して読み戻し、WebPだけをWebの `public/assets/` に置く。公開素材のクリスマス特別編は既存のVite出力を使う。
2. `schedule` に対象と日時を追加する。日時はタイムゾーン付きISO 8601の分境界とする。日本の日時なら末尾は `+09:00`。開始は公開時刻以降で、直前の終了から8分以上空ける。終了画面5分と次の案内3分が重ならないようにする。再放送する場合だけ同じIDと版を別の日時で指定する。再放送は自動で追加されない。
3. 必須検査と配信を、最初の案内準備が始まる放送4分前より十分早く完了させる。成果物と配信先で映像の尺、字幕同期、ハッシュとポスターを照合し、番組表とSchedulerの有効性を確認する。案内開始から終了編集の確認までは対象の版、日時、投稿先を維持する。
4. 放送終了時点からアーカイブで選べる。同じ版の再放送は重複させず先頭に移す。過去の日程を整理するときは、掲載を続ける回を先に `archives` へ移す。全日程を取り除くとSchedulerは無効になる。

| 項目 | 意味 |
|---|---|
| `episodeId`、`version` | 小文字英数字・ハイフンの不変IDと1以上の整数の版。差し替え時は版を上げる |
| `title`、`description` | 題名と番組の説明。各80・160文字以内 |
| `videoObjectKey`、`subtitleObjectKey`、`posterObjectKey` | 専用番組の動画・字幕は `activity-media/` 直下のSHA-256付きファイル名。公開素材とポスターは `assets/` 直下の名前。拡張子は順に `.mp4`、`.vtt`、`.webp`。外部URLを許さない |
| `fragmentSizes` | 専用番組だけが持つ初期化部分と各2秒区間のサイズ。視聴端末に渡す情報は配信方式 `fmp4-v1` と回・版、題名、説明、尺、ポスターに限る |
| `durationMs`、`contentType`、`checksum` | 1〜1,200,000ms、`video/mp4`、本編のSHA-256の小文字16進表記 |
| `publishedAt`、`status` | タイムゾーン付きの公開時刻と `PUBLISHED`。公開済みの素材だけを配信する |

週次運用は、制作済みの回と次の日時を同じ形式で追加すればよい。将来自動化する場合は、承認済みの素材を検査して番組表の変更を提案する工程を設ける。視聴者の操作や退出を配信開始の条件に含めない。

## 公式資料確認記録

| 確認日 | 対象 | 公式資料 | 反映 |
|---|---|---|---|
| 2027-01-02 | 定時放送と案内 | [起動](https://docs.discord.com/developers/activities/how-activities-work#interaction-response)・[投稿](https://docs.discord.com/developers/resources/message#create-message)・[Scheduler](https://docs.aws.amazon.com/scheduler/latest/UserGuide/schedule-types.html) | 本人への起動応答、時限ボタン、送信重複の抑制と1分前の準備 |
| 2027-01-02 | 入室時の本人確認 | [OAuth2](https://docs.discord.com/developers/topics/oauth2#get-current-authorization-information)・[SDK](https://docs.discord.com/developers/developer-tools/embedded-app-sdk#authorize)・[インスタンス](https://docs.discord.com/developers/resources/application#get-application-activity-instance) | 現在の認可情報と参加者の照合、Discordトークンをサーバー内で扱う方式 |
| 2027-01-01 | Activity | [概要](https://docs.discord.com/developers/activities/overview)・[仕組み](https://docs.discord.com/developers/activities/how-activities-work)・[初回構築](https://docs.discord.com/developers/activities/building-an-activity) | 埋込と認可、プロキシ、起動と参加 |
| 2027-01-01 | コマンド | [アプリコマンド](https://docs.discord.com/developers/interactions/application-commands#entry-point-commands)・[初回応答](https://docs.discord.com/developers/interactions/receiving-and-responding) | 起動用コマンドとGuildコマンドの分離、初回応答の期限 |
| 2027-01-01 | 認証・参加・通信 | [SDK](https://docs.discord.com/developers/developer-tools/embedded-app-sdk)・[参加者](https://docs.discord.com/developers/activities/development-guides/multiplayer-experience)・[通信](https://docs.discord.com/developers/activities/development-guides/networking) | 本人照合、参加状態の照合、相対URL |
