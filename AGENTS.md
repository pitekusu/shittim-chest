# 作業ガイド

`shittim_chest`の作業方針。詳細仕様・バージョン・進捗は実装と正本文書を参照する。

## 進め方と承認

- 依頼の完了に必要な調査・編集・試験・不具合修正を進める。調査だけの依頼では編集しない。
- 会話中の許可と制約を引き継ぐ。判断に不可欠な情報が不足する場合、未承認の破壊的操作や範囲拡大が必要な場合に限って確認する。
- 依頼された作業では、現行ポリシーが認める期限付きリスク受容は事前承認済みとする。
  検査で確認した対象・検出項目・根拠・期限を記録し、必須CIと配信ゲートを適用する。
  希望期間が上限を超える場合は上限を適用し、実際の失効日時を報告する。
- 既存の変更を保護し、衝突を避けて作業を続ける。失敗時は原因と副作用を確認してから修正する。
  外部writeやworkflowを再試行する前に、直前の結果と後片付けを確認する。
- 無関係な改善を含めない。P2以下のレビュー指摘だけで作業を止めたり、完了条件を増やしたりしない。
- 完了報告では変更点・確認結果・残件を簡潔に示す。

## ブランチとworktree

- 普段は主checkoutを`main`に置く。新しい変更作業の開始時に`git status`、`git worktree list`、Codexの添付worktreeを確認する。
  主checkoutで`git switch main`、`git pull --ff-only origin main`の順に実行し、そこから`codex/`で始まる作業ブランチを切る。
- 続行中の作業は該当するcheckoutを再利用する。worktreeの追加は未保存変更の保護や並行編集に必要な場合に限る。
  調査・検証だけの場合は既存checkoutを使う。別worktreeで新規作業を始める場合も、最新の`origin/main`からブランチを切る。
- Codex管理の作成・アーカイブを優先する。手動作成先は
  `${XDG_CACHE_HOME:-$HOME/.cache}/shittim-chest/worktrees/`に集約する。
- 親エージェントは、`main`への取り込みと依頼範囲の配信・検証の完了を確認して作業用worktreeを回収する。
  squash mergeではPRの最終headとマージコミットを照合する。主checkoutを`main`に戻して更新し、
  今回のローカル作業ブランチと、PR用に作成したリモートブランチを削除する。未取り込みの変更があるブランチは保持する。
- 回収前にGitの変更、未追跡ファイル、必要なignored成果物、実際に利用中のプロセスやチャットを確認する。
  過去のチャットへの添付だけで回収を止めない。未保存変更・未知の成果物・提出状態ファイルは保護し、
  非使用を確認して退避した場合は保持理由と復帰先を報告する。
- Codex管理はアーカイブし、手動作成は`git worktree remove`で回収する。
  アーカイブ機能が使えない場合は復元用の参照を確保してから`git worktree remove`を使う。
  worktreeの回収では`--force`や一括削除を使わない。

## 守る設計

- Web・Android・DiscordのUI、表示文言、ロゴを設計・実装・レビューするときは
  [共通デザインシステム](docs/30_共通デザインシステム.md)を使う。
  共通の判断基準は同書、画面固有の振る舞いと例外は各機能の設計書に記す。
- 標準API・採用済みモジュール・保守されているライブラリやActionを優先する。
  認証・配布・再試行などの既存機能と重複する独自実装は置き換える。
  独自処理はサービス固有の接続・安全条件に限り、残す理由を設計かコードに短く記す。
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

## Androidと関連Python

- Androidと認証・閲覧APIの依存判断は[Androidアプリ設計](docs/29_Androidアプリ設計.md)に従う。
  標準SDKと採用済みライブラリを先に確認し、依存の追加時は保守状況・ライセンス・脆弱性・互換性・安全な設定を確認する。
  必要になった変更で導入・固定し、行数削減を目的に層やラッパーを増やさない。
- 通常のテスト配布は`alpha`向けとし、[Android README](apps/records-android/README.md)のC39に従う。初回はC20を参照する。
  許可済みの配布は、提出状態・署名・Play反映・日本語の更新情報の照合まで進める。
- この端末ではAndroidのworktree・中間生成物・配布用仮想環境を`/tmp`のtmpfsに置かない。
  ローカルビルドと配布ヘルパーは`tools/run_android_build.py`を使い、
  出力と回収は[Android READMEのローカルビルド手順](apps/records-android/README.md#ローカルの一時ビルドをため込まない)に従う。
  SDK・JDK・共有キャッシュ・資格情報は一時領域へ複製せず、`/tmp`やキャッシュ全体は削除しない。

### この端末の配布資格情報

| 用途 | 保管先 |
|---|---|
| Play Developer API認証 | `${XDG_DATA_HOME:-$HOME/.local/share}/shittim-chest/play-api/service-account.json` |
| AABのupload key | `${XDG_DATA_HOME:-$HOME/.local/share}/shittim-chest/android-upload/upload-key.p12` |
| PKCS12の署名パスワード | Secret Serviceの`application=shittim-chest, purpose=android-upload-password`。ラベルは`Shittim Chest Android upload key` |

API認証と署名は別に検証する。JSONは存在・権限・形式だけを確認する。PKCS12は空パスワードで開けない。
パスワードは処理内で取得し、表示・記録・コマンド引数への指定をしない。
署名鍵やパスワードが見つからなければ保管経緯を調べる。復旧できなければ提出を止め、upload keyの再設定を含め本人と対応を決める。

## 参照先

| 対象 | 場所 |
|---|---|
| Core／討論runtime | `src/shittim_chest/`、`tests/` |
| Records API | `services/records/`、`contracts/records/` |
| Web・Android | `apps/records-web/`、`apps/records-android/` |
| AWS／CI／運用ツール | `infra/`、`.github/workflows/`、`tools/` |
| 仕様・運用・試験 | `docs/00_*`を索引に該当節を参照 |

依存の版と実行コマンドは、各projectのVersion Catalog・lockfile・`pyproject.toml`・`package.json`を正とする。

## 検証

- 影響範囲と必須CIに合わせて検証する。文書だけなら差分・参照・公開情報を確認する。
  新しい変更・失敗・未解決の懸念がなければ、成功済みの検証を繰り返さない。
- 実害のある不具合、動作、境界条件、再発防止を優先する。件数やcoverageを目標とせず、重い障害訓練を通常CIに混ぜない。
- Pythonは対象projectで`uv run --frozen`を使う。Webの見た目・操作の変更はPlaywrightで該当画面を確認する。
  IaCは関連testと対象stackのsynthを行い、全Core infra検証には`npm run check:infra`を使う。
- 必須CIを弱めず、外部障害・未実施・skipを成功扱いしない。最後に`git diff --check`を行う。

## 文書とGitHub・本番

- 仕様・動作・運用を変えたらGit管理の正本`docs/`を更新する。Vaultとの同期や非公開資料の取り込みは不要。
  文書変更時は`uv run --frozen python -m tools.check_docs`と`uv run --frozen python tools/check_public_surface.py`を実行する。
  公開文書にはsecret、private ID、障害相関ID、local絶対pathを含めない。
- 利用者に伝える機能・動作・主要構成を更新したら、同じ変更で「システム構成」のバージョン履歴に日本語で日時と変更内容を追記する。
  新規分は実際の記入日時（日本時間）を使う。前回までの未確定分は対応する配信成功を照合し、完了日時と実行URLを反映する。記載先と形式は[議事録設計](docs/24_シッテムの箱%20議事録設計.md)を参照する。
- GitHub write前に`gh auth status`と`gh api user --jq '.login'`を確認する。
  作業ブランチでcommitし、日本語のtitle・本文で通常PRを作る。必須CI・CodeQL成功後にsquash mergeする。
- 配信対象は差分、`tools/classify_ci_paths.py`、`docs/15_*`、workflowで決める。
  Core Releaseには同一SHAのRecords Release成功が必要。image変更時はdigest・SBOM・VEX・risk gateの整合を確認する。
- 許可済みの本番作業はEnvironment承認から配信後の確認まで進める。
  Releaseのsmokeに未依頼の有料生成・Discord投稿・親愛度resetを追加しない。
- PRの検査・レビュー待ちは `gh event listen` を優先する。必要なイベントは1本の接続にまとめる。
  CIの待機例は `gh event listen --resource "$PR_URL" --event com.github.pull_request.check_suite.status.changed.v1 --follow --timeout 10m`。
  接続・再接続の直後、通知時、タイムアウト時に最新のheadと検査・レビュー状況を読み直す。
  検査の完了は `gh pr checks` で必須CIとCodeQLの全件を照合して判断する。
  終了時は今回作成し、他で使用していない購読だけを削除する。
- `main`のCI、Release、イベントを利用できないPRは1 watcherで原則60秒以上の間隔で終端まで確認する。
  変化のない状態報告を繰り返さない。
