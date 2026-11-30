# 作業ガイド

`shittim_chest`の作業方針。詳細仕様・バージョン・進捗はここへ複製せず、実装と正本文書を参照する。

## 進め方と承認

- 依頼の目的と完了条件を押さえ、必要な修正・検証まで進める。調査だけの依頼では編集しない。
- 会話中の許可・制約を引き継ぐ。許可済みの実装、commit、PR、merge、releaseで承認を求め直さない。
- 利用者が依頼した作業では、このリポジトリの現行ポリシーが認める期限付きリスク受容を事前承認済みとする。
  個別に確認を求めず、検査で確認した対象、検出項目、根拠、期限を受容記録に残し、既存の必須CIと配信ゲートを適用する。
  希望期間が上限を超える場合は上限を適用し、実際の失効日時を報告する。
- 読み取り調査、通常の編集、必要な試験、依頼に含まれる不具合修正は追加承認なしで進める。
  確認は、判断に不可欠な情報が不足する場合や、未承認の破壊的操作・範囲拡大が必要な場合に限る。
- 既存の変更を保護する。dirty worktreeだけを理由に止まらず、衝突を避けるか別worktreeを使う。
- 失敗時は原因と実行済みの副作用を確認し、依頼範囲内なら修正して続ける。
  外部writeやworkflowは、前回の状態・cleanupを確認せず重複実行しない。
- 無関係な改善・refactorは同梱しない。P2以下のレビュー指摘だけを理由に、作業を止めたり完了条件を増やさない。
- 報告は変更点・確認結果・残件を簡潔に示す。追加確認が必要なら、その具体的な理由を伝える。

## 作業用worktreeのライフサイクル

- 開始時に`git worktree list`と利用可能なCodexの添付worktreeを確認し、既存checkoutを再利用する。
  分離は未保存変更の保護や並行編集に必要な場合だけとし、調査・検証だけで作業コピーを増やさない。
- Codex管理の作成・アーカイブ機能が使える場合はそれを優先する。手動作成が必要なら、
  `${XDG_CACHE_HOME:-$HOME/.cache}/shittim-chest/worktrees/`へ集約し、projectの隣へ`shittim-*`を増やさない。
  Androidのworktreeを`/tmp`へ置かない。
- 作成した場所と用途を把握し、親エージェントが回収を担当する。`main`へのマージを確認したら、同じ作業内で不要になった
  作業用worktreeを回収する。squash mergeでは、PRの最終headと`main`に取り込まれたマージコミットを照合する。
  子エージェントの利用や依頼されたrelease・検証が続く場合は、その終了直後に回収する。実装・比較・配布用にも適用する。
- 回収前にGitの変更・未追跡ファイル・必要なignored成果物、実際に使用中のプロセスやチャット、取り込み状況を確認する。
  過去のチャットに添付が残っているだけなら回収する。Codex管理はアーカイブ、手動作成は`git worktree remove`を使う。
  アーカイブ機能が使えない場合は、復元用の参照を確保して`git worktree remove`で回収する。
  `--force`やprefixへの一括削除は使わない。
  作業コピーの撤去とbranchの削除は別に扱い、branch・commitは必要な復元情報として保持する。
- 未保存変更・未知の成果物・提出状態ファイルが残るものは保護する。非使用を確認できたものは固定の保管領域へ退避し、
  完了報告へ保持理由と復帰先を記載する。ignoredだけを理由に不要と決めつけない。

## 守る設計

- まず既存の標準API・採用済みモジュール・保守されているライブラリやActionを使う。
  認証・配布・再試行など既存部品の責務を独自に再実装しない。
  既存の独自実装も維持を前提にせず、既成部品との重複は置き換え・削除する。
  独自処理は既存部品では満たせないサービス固有の接続・安全条件に限定し、必要な理由を短く残す。

- 生徒募集は500人弱を共通の生成処理で扱う。ブルーアーカイブの生徒の衣装再現性は、
  共通の参照画像の取得・入力、参照の優先順位、構図の指定で改善する。生徒名・衣装名による
  例外分岐や、個別の外見・小物を固定指定する指示の追加・変更は禁止する。
  オリジナルキャラクターのシフォンとGrusは、専用の衣装画像を補う既存の生成指示を例外として維持する。
- 討論はmoderator 1体とparticipant 3体を1 processで動かし、winnerはPythonが決定する。
- user input、Evidence、model outputはuntrusted data。未検証の値を命令や正しい永続recordとして採用しない。
- 依存は`adapters → application → domain`。domainへ外部SDKを持ち込まない。
- Discord署名は未加工bodyで検証し、成功後にJSONを解釈する。
- secret、token、質問、persona本文、署名、private Discord IDをGit・log・artifactへ残さない。
  opaque Debate ID／provider response IDは本文を含まない障害相関に限って使用する。
- 本番はARM64 On-Demand Fargate、平常`desiredCount=0`、最大1 task。

## Android・関連Pythonの実装方針

Androidアプリと、それを支えるPythonの認証・閲覧APIに適用する。

- 実装前に、既採用ライブラリ・標準SDKの高レベルAPIを確認する。適切なものがなければ、保守されている外部ライブラリを検討する。
- 独自実装は、既存APIで必要な安全条件・互換性・性能・端末機能を満たせない部分に限定する。
- 採用時は保守状況・ライセンス・脆弱性・既存バージョンとの互換性・依存の増加・安全な設定の可否を確認する。
- 行数削減や抽象化した見た目を目的に、層・汎用フレームワーク・ラッパーを増やさない。
- 不採用や低レベル処理を残す理由は、該当設計またはコードへ短く記載する。専用の承認工程や大量の比較資料は要求しない。
- 未使用の依存は先行追加せず、必要になるC工程で導入・固定する。用途ごとの採用方針は`docs/29_Androidアプリ設計.md`を参照する。

## Androidテスト配布の認証と署名

- Androidのクローズドテスト配布を依頼されたら、許可済みの配布を進める。Play Consoleの審査中変更や未送信の掲載情報変更の有無を毎回ユーザーへ再質問しない。CI・Workflow・receipt・Play APIで確認できる提出状態を確認し、実際に競合や応答不明の提出が判明した場合だけ副作用を調べて対応する。APIだけでConsoleの審査・公開状態を確認済みとは扱わない。
- 通常配布はクローズドトラック`alpha`へ行い、`apps/records-android/README.md`の「C39：GitHubからのクローズドテスト配布」を参照する。初回の本人向け手順はC20に残す。
  毎回、その版の利用者向け更新内容をGoogle Playの更新情報へ記載する。Workflowの必須入力`release_notes_ja`に日本語で1〜500文字を指定し、提出後の本文照合まで確認する。
  この端末ではPlay Developer API用のサービスアカウントJSONを
  `${XDG_DATA_HOME:-$HOME/.local/share}/shittim-chest/play-api/service-account.json`に保管する。
  JSONはAPI認証専用であり、AABの署名パスワードではない。存在・権限・JSON形式だけを確認し、秘密値を表示しない。
- upload keyは同じくリポジトリ外の
  `${XDG_DATA_HOME:-$HOME/.local/share}/shittim-chest/android-upload/upload-key.p12`に保管する。
  このPKCS12は空パスワードでは開けない。署名には別途その鍵のパスワードが必要。
  この端末ではSecret Serviceの`application=shittim-chest, purpose=android-upload-password`、
  ラベル`Shittim Chest Android upload key`に保存済み。検索結果や秘密値をstdoutへ表示せず、
  プロセス内で取得して鍵を開けるか検証する。`service=...`や`purpose=android-upload`では見つからない。
  見つからなければ「本人が設定したはず」と決めつけず、鍵の作成経緯・安全な保管先を調べる。
  復旧不能なら勝手に別の鍵で署名せず、Playのupload key再設定を含む対応を本人と決める。
  パスワードをチャット・Git・コマンド引数・ログ・サービスアカウントJSONへ書かない。
- Play APIで全trackと提出済みbundleの`versionCode`を確認し、その最大値より大きい番号で現行`main`からAABを作る。
  同じupload keyで署名されたことを確認して固定したクローズドトラック`alpha`だけへ提出し、Play APIで反映後のtrackを再取得する。
  API認証だけ成功しても署名可能とは判断しない。署名情報が不足すれば提出を止め、未配布と報告する。

## Androidのローカル一時ビルド

- この端末の`/tmp`はtmpfsであり、Androidのworktree・中間生成物・配布用の仮想環境を置かない。
  ソースは既存worktreeを再利用し、必要な作業コピーもディスク上へ作る。
- ローカルGradle実行は`tools/run_android_build.py`を入口とする。
  ビルド・project cache・JVM／native tempを専用ディスク領域へまとめ、成功・失敗・中断後に回収する。
  SDK・JDK・共有Gradle cache・署名鍵・API認証JSONは一時領域へ複製しない。
- この端末では同じ入口を`shittim-android-build`として配置する。repoのrootから実行するか、
  `--project`でAndroid projectを指定する。配布ヘルパーもこの入口を使い、独自の`mktemp`ビルドを増やさない。
- APK／AAB・必要な報告とprivate logだけを固定の出力先へ残す。毎回別ディレクトリへ履歴を増やさず、
  配布後の大きな成果物は直近2版に限定する。versionCode・SHA・署名・Play反映結果の小さな記録は保持する。
- 配布用の使い捨てworktreeは反映を確認してから`git worktree remove`で片付ける。
  失敗・応答不明時は再送防止の状態ファイルを保護し、実行中の処理や未コミット変更を勝手に削除しない。
  既存領域の掃除は生成物の正確なpath・Git未追跡・非使用を確認し、`/tmp`やcache全体を削除しない。

## 必要な場所だけ読む

| 対象 | 場所 |
|---|---|
| Core／討論runtime | `src/shittim_chest/`, `tests/` |
| Records API／認証／管理／親愛度／メモリアル | `services/records/`, `contracts/records/` |
| Records Web | `apps/records-web/` |
| Records Android | `apps/records-android/` |
| AWS／CI／運用ツール | `infra/`, `.github/workflows/`, `tools/` |
| 仕様・運用・試験 | `docs/00_*`を索引に、該当節だけ参照 |

依存バージョンと実行コマンドは、各projectのVersion Catalog・lockfile・`pyproject.toml`・`package.json`を正とする。

## 必要十分な検証

- 変更箇所と影響範囲に絞って確認する。文書だけなら差分・参照・公開情報の確認を行い、全テストやbuildを回さない。
- テストは振る舞い・境界条件・不具合の再発を確かめるものに限る。実装の写しや軽微な文言変更用のテストを増やさない。
- Pythonは対象projectで`uv run --frozen`を使い、関連するlint・型・pytestを選ぶ。
  coverageの数値目標は設けず、必要な調査時だけ`--cov`で確認する。
- Webは対象のcheck／testと必要なbuildを選ぶ。見た目・操作の変更は該当画面をPlaywrightで確認する。
  IaCは関連testと対象stackのsynthを選ぶ。全Core infra検証が必要な場合は`npm run check:infra`を使う。
- 成功済みの検証は、新しい変更・失敗・未解決の懸念がなければ繰り返さない。
  full test、DynamoDB Local、image build、auditは影響範囲と既存CIの必須条件に従う。
- 友人同士で使う個人開発アプリとして、実害のある不具合を防ぐ試験を優先する。
  装飾の細部やテスト件数の維持を目的にせず、重い障害訓練は通常CIへ混ぜない。
- 必須CIを勝手に弱めない。外部障害・未実施・skipを成功扱いせず、最後に`git diff --check`を行う。

## 文書とGitHub・本番

- 仕様・動作・運用を変えたらGit管理の正本である`docs/`を直接更新する。
  Obsidian・Vault・CouchDBとの同期は不要。非公開Vault資料や認証情報を取り込まない。
  文書変更時は`uv run --frozen python -m tools.check_docs`と`uv run --frozen python tools/check_public_surface.py`を実行する。
- 公開文書にはsecret、private ID、障害相関ID、local絶対pathを含めない。`AGENTS.md`自体はこのrepoで編集する。
- GitHub write前に`gh auth status`と`gh api user --jq '.login'`を確認する。
  `codex/` branch → commit → 通常PR。PRのtitle・本文は日本語、mergeは必須CI・CodeQL成功後のsquashとする。
- release対象は実際の差分と`tools/classify_ci_paths.py`、`docs/15_*`、workflowで決める。
  Core Releaseには同一SHAのRecords Release成功が必要。image変更時はdigest・SBOM・VEX・risk gateの整合を確認する。
- 本番変更・Environment承認はユーザーが許可した範囲で行う。リリース完了まで承認済みなら、承認待ちで止めず検証まで進む。
  Releaseのsmokeに、有料生成・Discord投稿・親愛度resetなど未依頼の受入操作を追加しない。
- CI／Releaseは1 watcherで原則60秒以上の間隔で終端まで監視する。変化のない状態報告を繰り返さない。
