---
aliases:
  - The Shittim Chest GitHub詳細設計
tags: [project, shittim-chest, github, ci-cd, detailed-design]
status: current
created: 2026-07-16
updated: 2027-01-02
---

# GitHub・CI-CD詳細設計

[ドキュメント索引へ戻る](00_シッテムの箱_ドキュメント索引.md)

PRの検証、依存更新、署名した成果物の本番配信を扱う。

| 確認したいこと | 参照先 |
|---|---|
| 変更に必要な試験 | [試験・品質保証設計](18_試験・品質保証設計.md) |
| スタック・権限・データの所有範囲 | [AWS・CDK設計](14_AWS・CDK詳細設計.md) |
| 失敗時の調査と復旧 | [運用保守設計](17_運用保守・監視・障害対応設計.md) |
| 実際の配信・検証履歴 | [実装・試験・検証記録](20_実装・試験・検証記録.md) |

## 1. リポジトリと変更の流れ

公開リポジトリの既定ブランチは`main`。
ソース・IaC・ツール・サンプルはMIT、`docs/`と`AGENTS.md`は留保された文書として扱う。
秘密情報、非公開Discord識別子、質問、人格本文をコミット、成果物名、実行サマリーへ含めない。

```mermaid
flowchart TD
  branch[codex/ ブランチ] --> pr[日本語の通常PR]
  pr --> checks[必須CI・CodeQL・レビュー]
  checks --> merge[スカッシュマージ]
  merge --> main[固定した main SHA]
  main --> records[Records Release]
  records -->|同一SHAで成功| core[必要な場合のみ Core Release]
  core --> smoke[構造確認・後片付け]
```

`main`へ直接プッシュせず、下書きではない通常PRを使う。
GitHubへ書き込む前に`gh auth status`と`gh api user --jq '.login'`で操作アカウントを確認する。
完全SHAで許可されている外部Actionを更新する場合は、公式タグとの一致を確認し、リポジトリのAction許可リストへ同じSHAを追加する。
許可済みの旧SHAは既存mainの配信との互換性を保つため残し、SHA必須条件や許可元の範囲は広げない。
承認済みの工程は重ねて承認を求めないが、承認範囲を超える本番操作へ拡張しない。

### 変更対象の決定

配信とCIの範囲は[変更パス分類](https://github.com/pitekusu/shittim-chest/blob/main/tools/classify_ci_paths.py)と
実際の差分で決める。「Webだけ」「文書だけ」という呼び名だけでは判定しない。
Pythonの配布パッケージの説明は `PACKAGE_DESCRIPTION.md` で管理し、コンテナとRecordsの検証入力に含める。ルートの `README.md` は文書検査の対象とする。
Recordsだけの変更でFargateイメージを変更しない場合は、Core配信を追加しない。
Core配信を行う場合は、変更内容にかかわらず同じSHAのRecords配信成功が必要である。

検証フラグは依存関係に沿って分け、混在差分は必要範囲の和集合を使う。

| 変更入力 | 個別に実行する検証 |
|---|---|
| Records Python・専用lock | Records Python・契約 |
| Records公開契約 | Records Python・契約・Web |
| Records Web | Web。Pythonが参照するHTML・フォント・ライセンス入力はPython・契約にも伝播 |
| 共通インフラ・ルートnpm依存 | 共通CDK・Records synth |
| Coreソース・共有Python依存・Docker入力 | Core試験・package・コンテナ・Records Python・契約 |
| Coreの試験のみ | Core試験。コンテナ検証ツールはコンテナにも伝播 |
| Android | Android |
| docs・AGENTSのみ | 個別の重い検証は対象外。共通品質・公開情報・セキュリティ・CodeQLは継続 |
| ホストのNode.js・Python固定値と配布一覧・変更パス分類の試験 | 共通品質とセキュリティ、Core試験・package、CDK、Records、Android |
| 未知・空差分・分類基盤・手動全検証 | 全対象 |

既存の`core`・`records`・`runtime_container`・`android`出力名は維持し、
`core_tests`・`core_package`・`infra`・`records_python`・`records_web`を個別出力する。
Webの依存署名監査も同じ差分から判定し、依存定義・ロック・設定の変更時と手動全検証時に実行する。
分類失敗や出力欠落は対象外にせず不合格とする。改名は旧名と新名の両方、削除は削除前のパスを分類する。
複数の役割を持つワークフローの差分は、マージベースと試験対象から既知のホスト固定値だけを正規化して比較する。
`ci.yml`の共有環境、`security`のソースSBOM、`container-arm64`、`grype`、およびCore Releaseのコンテナ処理に差分がある場合は、コンテナ検証を実行する。
ツール台帳では監視用Pythonの参照先だけを同様に比較し、スキャナーの配布物やSHA-256の変更はコンテナ検証を実行する。
分類実装の変更はコンテナを含む全対象を検証する。
コンテナ対象外の差分でも、共通の依存監査、CodeQLと必須ステータス判定を実行する。

## 2. 継続的インテグレーション

GitHub-hosted runnerはUbuntu 26.04に固定する。x64は`ubuntu-26.04`、
コンテナ検証とCore／Records配信のARM64ジョブは`ubuntu-26.04-arm`を使う。
`ubuntu-latest`によるOSの自動切替は使わず、CPUアーキテクチャは維持する。

### Coreと共通検証

`ci.yml`はPR、`main`へのプッシュ、手動実行に対応する。
最初の`changes`が範囲を判定し、次の検証を必要な条件で実行する。

| ジョブ | 確かめるもの |
|---|---|
| quality | ロックファイル、整形、Ruff、ty、依存方向、ツール固定値 |
| tests | Pythonの単体・性質・永続化試験、DynamoDB Local |
| security | シークレット検査、依存監査、ソースSBOM |
| package | 再現可能なwheel/sdist |
| cdk | TypeScript、Vitest、cdk-nag、CoreとRecordsのテンプレート生成、npm audit |
| container-arm64 | 本番イメージ、実行方針、SBOM、設定ダイジェスト |
| grype | 生スキャン、VEX適用、修正可能/残存リスクの判定 |
| docs-public-safety | 文書構造、参照、公開情報、ライセンス境界 |

uvを導入するworkflowは、完全SHAで固定した`setup-uv`に`require-checksums: true`を指定する。
Actionに対象版のchecksumが同梱されていない場合は、公式リリースの配布物と照合したSHA-256をrunnerのアーキテクチャごとに`checksum`へ指定する。
Actionやuvを更新するときは、使うrunnerのOS・アーキテクチャに対応するchecksumがあることを確認する。

### tyのコードスキャン連携

CoreとRecordsの両方でtyのプロジェクト管理に`uv`を指定し、`missing-direct-dependency`を警告として有効にする。
直接importするライブラリは各プロジェクトの依存に宣言し、テスト専用の型スタブは開発用の依存に含める。
ローカルとCIで同じ設定を使い、未宣言の依存を検出した場合もtyの終了コードをそのまま採用する。

Coreの`quality`とRecordsの`records-python`は、ty標準の`--output-format sarif`を使い、
結果をrunnerの一時領域へ出力する。既存の完全SHA固定`github/codeql-action/upload-sarif`で
`ty-core`／`ty-records`を別categoryとして登録し、リポジトリrootからの該当行を表示する。
tyの終了コードは維持し、型エラー時も結果を送信する。`continue-on-error`や`--exit-zero`は使わない。
`security-events: write`はこの2ジョブへ限定し、通常の`pull_request`イベントと標準tokenを使う。
別workflowへの成果物引継ぎ、`pull_request_target`による昇格、raw SARIFの汎用artifact公開は追加しない。

### Pythonの試験実行

Coreの`tests`は、開発依存の[pytest-xdist](https://pytest-xdist.readthedocs.io/en/stable/distribution.html)を使う。
3つのworkerが`worksteal`で残りの試験を分け合い、worker異常終了時は再起動しない。
CIではCoreとRecordsが各ジョブで`tools/run_dynamodb_local.py`を使い、DynamoDB APIの応答を確認してから全試験を実行する。
Recordsでは添付画像を含む複数のモジュールがDBを使うため、ファイルを限定しない。botocoreのTLS試験はRecordsの環境で別途実行する。

Coreの非同期試験は`pytest-asyncio`を使い、fixtureに合わせて`asyncio_default_fixture_loop_scope = "function"`を明示する。
CoreとRecordsは未使用のAnyIO pytest pluginを`-p no:anyio`で自動登録対象から外す。実行時のAnyIOは維持する。
両方のstrict config／markerとCoreの警告のエラー扱いを維持し、AnyIO固有のfixtureやbackendの導入時にpluginの互換性を再評価する。

### 標準プロファイラによるローカル計測

対象プロセスと同じPython minorの標準プロファイラを使う。利用できる標準sampling profilerでは、
同じ固定入力をwallとCPUで別々に計測してI/Oなどの待機とCPU処理を分ける。C拡張への帰属が必要な場合だけnative frameを有効にする。
短い固定fixtureは標準の `cProfile` でも計測できる。取得時と同じminorの `pstats` で結果を読む。

RecordsのOGPレンダラとLambda配布ZIPは、リポジトリルートから固定fixtureで計測する。

```sh
uv run --project services/records --frozen python -m services.records.tools.profile_workload ogp
uv run --project services/records --frozen python -m services.records.tools.profile_workload zip
```

`first_ms` は対象のimportと初回処理、`warm_median_ms` は同じプロセスでの再実行の中央値を示す。
同じ入力・Python・マシンで比較し、本番Lambdaの初期化時間はCloudWatchで確認する。

公開ソースと合成入力を使い、利用者の質問・生成結果・秘密値を計測しない。
結果の原本はprivate cacheへ保存し、共有する場合は端末のパスを除いた関数名・回数・時間だけを使う。
過去のコマンド例と合成入力の計測結果は[整理前の記録](https://github.com/pitekusu/shittim-chest/blob/d90665b0fc369b30f4960095bbb88dfa5bcc36ea/docs/15_GitHub・CI-CD詳細設計.md#標準プロファイラによるローカル計測)を参照する。

### Records検証

| ジョブ | 確かめるもの |
|---|---|
| records-changes | Recordsの変更範囲 |
| records-python | 固定依存、監査、整形・型・単体・DynamoDB Local、OpenAPI・JSON Schema等の生成物一致 |
| records-web | 整形・型・単体試験・ビルド・Playwright・依存監査。ブラウザーのセットアップを含め上限15分 |
| records-gate | 変更範囲の判定とPython・Webの結果を集約 |

「システム構成」がWebの外から読むCoreのPythonロック、CDKの依存定義、コンテナポリシーとモデル設定の変更もRecords WebのCI対象とする。
Records WebのビルドはCI・Records Releaseとも、Webプロジェクト内で`pnpm run build`を実行する。
5つのHTMLが共通で読み込む初期モジュールをRolldownの [`$initial` タグ](https://rolldown.rs/reference/TypeAlias.CodeSplittingGroup) でまとめる。各画面の動的importは分離したまま、初回のJavaScript転送量とファイル数を抑える。
フォント原本・分割WOFF2・生成CSSのchecksum、Vite+ build、遅延ルートの所有境界と各HTML入口の初期static import closureのgzip上限、公開4ページの初期HTMLメタデータと規約・ポリシー・削除申請の静的本文・リンクを一括して検証し、直接`vp build`だけを実行して前後の検証を省かない。

Records CIは[Chromium Headless Shell](https://playwright.dev/docs/browsers#chromium-headless-shell)を`--only-shell`で導入し、デスクトップとモバイルを合わせて3 workerで試験する。
CIではtraceの収録を無効にする。Playwrightが失敗した場合だけ、`test-results`内の`*-actual.png`・`*-expected.png`・`*-diff.png`を固定したupload-artifact Actionで7日保持する。
trace・動画・HTML report・他の添付画像はアップロードしない。比較画像がない失敗では保存を省くが、元のブラウザー試験の失敗は成功に置き換えない。

共通の必須ジョブ`cdk`は依存を一度インストールし、明示的な監査、TypeScript、全インフラのVitest、CoreとRecordsのテンプレート生成を実行する。
対象外PRでも`records-gate`は明示的な対象外の成功結果を返す。
`tests`・`package`・`cdk`・`container-arm64`・`grype`は、必須チェックと実処理を同じジョブで実行する。
Androidの必須チェックは`android-gate`に集約する。
分類成功と明示的な対象フラグを先に検証し、対象外だけ重い処理を省く。終了時には必要な試験・成果物の
step outcomeとconclusionを検査し、未実行・失敗・キャンセルやcontinue-on-errorによる失敗の隠蔽を通さない。
対象外と実行成功は各ジョブのSummaryで区別する。
Playwrightの環境、代表画面の比較、調査用成果物は[試験設計](18_試験・品質保証設計.md)を参照する。

### Webで失敗した試験だけを再実行する

Webの同じ名前の失敗testを修正している間は、project内で次を使う。
`test:failed`はVitestの標準`--last-failed`だけを呼ぶaliasであり、独自cacheや自動fallbackを持たない。

```bash
cd apps/records-web
pnpm run test:failed
```

標準results cacheに直前の失敗がない場合は終了値1となる。
`--passWithNoTests`を加えて成功へ置き換えない。
失敗testの名前を変えると選択から外れ、実行0件でも終了値0になる場合があるため、
testの追加・改名、失敗履歴がない場合、変更完了前にはflagなしで全件を実行する。

```bash
pnpm exec vp test run
```

CIと`verify`は既存の全件試験を維持し、このaliasへ置き換えない。
選択と終了値は[Vitestの仕様](https://vitest.dev/guide/cli.html#last-failed)に従う。

### ローカルでブラウザー試験の失敗ログに絞る

試験件数を変えずに、失敗と再試行の診断を確認する場合は、Playwright標準の`failures` reporterを選ぶ。

```bash
cd apps/records-web
pnpm run test:e2e --reporter failures
```

試験の選択は維持したまま出力を絞る。[Playwrightのfailures reporter](https://playwright.dev/docs/test-reporters#failures-reporter)を参照する。

### CodeQLの既存3言語の移行とAndroid追加

[codeql.yml](https://github.com/pitekusu/shittim-chest/blob/main/.github/workflows/codeql.yml)のadvanced setupでPython、JavaScript/TypeScript、GitHub Actions、Java/Kotlinを
`security-extended`で解析する。Java/Kotlinは `manual` で `:app:assembleDebug` を実行し、実ソースを抽出する。他の3言語は `none` を使う。
PythonとJavaScript/TypeScriptの抽出は、`.python-version`と`.node-version`が指定するCIと同じ実行環境を使う。
Android抽出では[setup-gradleの読み取り専用設定](https://github.com/gradle/actions/blob/main/docs/setup-gradle.md#using-the-cache-read-only)でGradle User Homeを復元する。
コンパイルは[Android設計](29_Androidアプリ設計.md#javakotlinのcodeql)に従って毎回実行し、Kotlin更新時もPRと同じ変更のmainで4言語の解析・送信を確認する。

PR、mainへのpush、定期実行、手動実行が対象。共通配信判定では `Analyze (java-kotlin)` を含む全4言語の成功が必要。
default setupからの移行判断と当時の抽出結果は[整理前の記録](https://github.com/pitekusu/shittim-chest/blob/d90665b0fc369b30f4960095bbb88dfa5bcc36ea/docs/15_GitHub・CI-CD詳細設計.md#codeqlの既存3言語の移行とandroid追加)を参照する。

### Android検証（C03）

`ci.yml`の`changes`がAndroidを対象と判定したら、同じコミットで`android-lint`と`android-device`を別のrunnerで並列に実行する。
端末試験はLintの終了を待たずに開始できる。両ジョブはそれぞれ必須stepのoutcomeとconclusionを検証する。
マージ・配信に必要な`android-gate`は常に実行し、分類成功と両ジョブの結果を`tools/check_ci_scope.py`で確認する。
対象なら両方の成功、明示的な対象外なら両方のskipを要求する。

CI、CodeQL、Dependency Graph、Android配布は[共通のJDKセットアップ](https://github.com/pitekusu/shittim-chest/blob/main/.github/actions/setup-android-jdk/action.yml)を使う。
Adoptiumの検索APIが停止しても同じJDKを取得できるよう、`.java-version` のビルド番号まで含む版から
[Temurin 21の公式配布先](https://github.com/adoptium/temurin21-binaries/releases)のLinux x64アーカイブと署名を直接指定する。
固定したSHA-256と[Adoptiumの署名](https://adoptium.net/installation/gpg-verification/)を展開前に検証し、
`actions/setup-java` の `jdkfile` で検証済みファイルを導入後、`IMPLEMENTOR_VERSION` を照合する。
JDK更新時は `.java-version` と共通Actionの `JDK_SHA256` を同時に更新する。
同梱の `adoptium.asc` は[従来のsetup-javaの公開鍵](https://github.com/actions/setup-java/blob/77dd5b2ce225ea11469928ac317850245a74ae78/src/distributions/temurin/adoptium-key.ts)と同じもので、
鍵変更時は配布元が公開する指紋と照合して `SIGNER` も更新する。

| 検証 | 内容 |
|---|---|
| ツールチェーン | JDKはAndroidの`.java-version`、GradleはWrapper、SDK／Build Toolsはアプリの固定値と一致 |
| `android-lint` | Spotless＋ktfmtのGoogle StyleでKotlinとGradle Kotlin DSLを検査し、Android Lintを実行する。`--continue`で整形違反時もLintを試み、どちらの失敗も不合格にする |
| `android-device` | debug APKとテストAPKをビルドし、API 36 x86_64のエミュレーター1台で認証・鍵・暗号化保存・DB・API・同期などの非画面instrumentation testを実行する |
| 画面・操作の確認 | 既存試験を保持し、UI変更時と配布前に対象を選んで実行。手動CIの`android_screen_tests`で全試験を選択可能 |
| 端末試験の結果 | `android-device`が実行済みJUnit結果を確認する。結果欠落・0件・失敗・取消・skipは不合格 |
| 成果物 | Lintと端末試験のレポートを各ジョブで別々に7日保持。APK配布・署名・Play認証は行わない |

通常のPRとmainではAndroidJUnitRunnerの `notAnnotation` で `@ScreenTest` を除く。
UI変更時・配布前には関連する画面試験を選び、手動CIで全件を確認する場合は `android_screen_tests` を使う。
Gradleとシステムイメージのキャッシュはmainだけが保存する。AVDは実行ごとに作成し、スナップショットを使わずに起動する。
同じ一時runner内のdebugビルドと端末試験は[Gradle Daemon](https://docs.gradle.org/current/userguide/gradle_daemon.html)を再利用する。キャッシュがあっても端末試験を実行する。

### Web・CDKのツール実行

Records WebのCIとReleaseは同じ固定 `setup-vp` でNode・Vite+・pnpmを選び、
`packageManager` と実行中pnpmの完全一致を確認して `vp install --frozen-lockfile` を実行する。
キャッシュの保存はmainだけとし、検証に失敗した場合は通常の導入へ戻す。
別のキーから復元したpnpmストアは、[setup-vpの標準処理](https://github.com/voidzero-dev/setup-vp/blob/v1.23.2/README.md#prune-the-pnpm-store)で保存前に未使用パッケージを整理する。
対象はプロジェクト外のストアで、lockが変わらず全パッケージを導入できた場合に限る。CIとReleaseで同じ固定SHA・導入先・キャッシュ設定を検査する。
Records WebのCIでは凍結インストール後に `pnpm audit engines` を実行し、固定Node.jsと実行環境に対する依存の互換性をジョブサマリーに記録する。
非互換と監査不能を区別して報告し、いずれの場合も書式・ビルド・ブラウザ試験へ進む前に不合格とする。
パッケージ・lock・workspace設定・依存パッチ・関係するnpm設定が変わる場合と手動全検証では `pnpm audit signatures` も実行し、署名検証失敗は不合格とする。

書式・lint・型は `pnpm run check` に集約する。workspace外にある共有契約やnpm設定も検証入力であるため、通常の検証では依存キャッシュとタスク結果キャッシュを区別する。
共通CDKとWebのTypeScriptは `target` と標準ライブラリを `ES2026` にそろえ、Webは `DOM` と `DOM.Iterable` も使う。Viteのブラウザー対象は別に管理する。
Webでは `vp check` に続けて `tsc --noEmit` を実行し、依存の型宣言も検査する。型の探索先をWeb内に限定し、CDK側のChaiと区別する。
[Vite+の静的な設定読み取り](https://github.com/voidzero-dev/vite-plus/releases/tag/v1.11.1)では `vite.config.ts` の冒頭の処理が実行されない場合がある。
`pnpm run check` から `contracts:check` を明示的に呼び、API契約と生成済みの検証コードの不一致を検出する。
DOMの型はVitestにそろえ、jsdomではjest-domの照合処理だけを登録する。
画像ビューアの `yet-another-react-lightbox@3.33.2` はZoomの型宣言に足りない2つのimportだけをpnpmで補い、上流の修正版に更新するときにパッチを外す。
CDKをローカルで修正中は `npm run test:infra:failed` で直前の失敗を再確認できる。CIは対象の全件を実行する。
`npm run synth` または `npm run synth:records` の後に `npm run cdk -- explore --output cdk.out` を実行すると、ブラウザーでconstruct構成とCloudFormationテンプレートを確認できる。

### Androidクローズドテスト配布（C39）

[Android Closed Release](https://github.com/pitekusu/shittim-chest/blob/main/.github/workflows/android-release.yml) は `main` のSHAを指定する手動配布である。同一SHAの最新CI・Records CI・CodeQLを確認し、署名と内容を検証した同一AABだけをクローズドトラック `alpha` へ提出する。Play API認証はGitHub OIDCからの短寿命資格情報を使い、AAB署名用の鍵と分ける。

資格情報の設定、必須の日本語更新情報、提出後の照合、競合・応答不明時の調査は [Androidアプリ設計](29_Androidアプリ設計.md#c39クローズドテスト配布の自動化) に定める。提出結果の照合、Playの審査・公開状態、実機更新はそれぞれ確認する。

### Python依存の期限付きリスク受容

CoreとRecordsの凍結依存は、全グループを `pip-audit --strict --require-hashes` で監査する。
2026年12月22日の[Core](https://github.com/pitekusu/shittim-chest/actions/runs/51066231436)と[Records](https://github.com/pitekusu/shittim-chest/actions/runs/51066232087)で、
両方に固定したPillow 13.0.0の[CVE-2026-137940](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9)を検出した。
整数画像に対して `ImageMath` の除算・剰余を行うとプロセスが停止する可能性がある。
PyPIに修正版がなく、両サービスが該当の演算を使わないため、事前承認に基づきこの1件だけを
2026年12月29日00:00 UTCまで受容した。

2026年12月29日に[Coreの監査](https://github.com/pitekusu/shittim-chest/actions/runs/52426134630)と[Recordsの監査](https://github.com/pitekusu/shittim-chest/actions/runs/52426134652)が上記の期限で停止した。
[PyPI](https://pypi.org/project/pillow/)とGitHubのアドバイザリで修正版なし、両lockで13.0.0、両サービスで該当演算の参照なしを再確認した。
事前承認に基づき、同じ未修正の1件だけを再評価日から7日間受容し、2027年1月5日00:00 UTC（同日09:00日本時間）に失効する。

`tools/check_pillow_audit.py` は監査の終了コードとJSON全体を確認し、受容時は警告を残す。
未検査の依存、監査エラー、他の検出、版やIDの相違、修正版の記載、対象APIの参照、期限切れは拒否する。
修正版の公開時に両lockを更新し、期限付き判定を削除する。コンテナの検査・承認は別に適用する。

### npm監査サービスの障害

`npm audit`/`pnpm audit`は通常どおり必須である。
Coreの`npm run audit:infra`とWebの`pnpm run audit`は、各監査の完全なJSONを
共用の`infra/check-audit.mjs`へ渡し、package・advisory・severityが一致する未失効の受容だけを適用する。
例外の`expires`は`YYYY-MM-DD`形式の実在する日付を指定する。`Temporal.PlainDate`でUTCの当日と比較し、指定日00:00 UTCから失効する。
受容ファイルはinfraとWebで分け、別projectの受容を流用しない。pnpm形式の読取を共用gateへ追加し、
期限切れ・未知の検出・不正な応答・未使用の例外は従来どおり拒否する。
CIとRecords Releaseは、このpackage scriptを既存のnpm障害確認ラッパー経由で実行する。
npm公式Statuspageで「Security Auditコンポーネントの劣化」と「同コンポーネントに紐づく進行中インシデント」を
同時に確認できた実行だけ、Node系の外部監査を省略し、警告を残す。
公式情報の取得失敗・不正な形式・インシデント不明は拒否し、監査で検出された脆弱性や通常の非0終了を省略理由にしない。
ビルド、試験、CodeQL、Grype、依存レビュー等は継続する。省略した監査を成功として記録しない。

### CDK依存の期限付きリスク受容

ID・パッケージ・重大度・理由・期限の正は`infra/npm-audit-exceptions.json`とする。
npm標準reportの`via`がパッケージ名を参照する場合は、参照先のadvisoryまでたどって照合する。
参照欠落・循環・空または不正なmetadataは拒否し、例外のパッケージ名は参照元の依存元でなくadvisoryを持つ末端へ束縛する。
未知ID、パッケージ／重大度の不一致、期限切れ、未使用の例外は拒否する。
同じ勧告が複数パッケージに出た場合は、IDとパッケージの組ごとに受容を照合し、同じ組の重複は拒否する。

2026年12月31日の[PR #1054のCDK監査](https://github.com/pitekusu/shittim-chest/actions/runs/52941096028)で、
aws-cdk-lib 2.279.0に同梱されたminimatch 11.0.12と@isaacs/nonrecursive-glob-match 1.1.0に
[キャッシュの保持](https://github.com/advisories/GHSA-69rp-mmxg-f33g)、
minimatchに[コンパイル時のCPU消費](https://github.com/advisories/GHSA-p9q2-3w37-w9wr)と
[展開後のメモリ消費](https://github.com/advisories/GHSA-x3pc-7mcg-p4r2)を確認した。
同日の公式npm配布物2.280.1もそれぞれ11.0.22、1.1.10で、全件の修正を含まない。
CDKはビルド資材の照合に使い、DiscordやWikiから受け取った文字列をパターンとして渡さない。
本番Pythonには同梱しない。事前承認の範囲で該当する中程度の4組を2027年1月7日09:00（日本時間）まで受容する。

受容の追加は承認された対象と期限に限る。親依存が修正版を選べるようになった場合は実際の解決結果を確認して受容を削除し、通常の監査を行う。
CDK同梱minimatchのGHSA-3924-r96c-gp9wは、aws-cdk-lib 2.279.0の公式npm配布物で11.0.12への更新を確認して受容を削除した。
過去の判断は[整理前の記録](https://github.com/pitekusu/shittim-chest/blob/d90665b0fc369b30f4960095bbb88dfa5bcc36ea/docs/15_GitHub・CI-CD詳細設計.md#cdk依存の期限付きリスク受容)を参照する。

## 3. 依存と配信ツールの更新

採用バージョンはロックファイル、プロジェクト設定、ワークフローの固定値を参照する。
Dependabotの対象、頻度、cooldownと例外は[設定ファイル](https://github.com/pitekusu/shittim-chest/blob/main/.github/dependabot.yml)で管理する。

| 更新対象 | 一緒に確認するもの |
|---|---|
| Python | `.python-version`、両プロジェクトの制約・lock・Ruff、uv、CDKのLambda runtime、ARM64 wheelとコンテナ |
| Node | 26系。 `.node-version`、ルートとWebの `engines`、固定CIツール、Node型、CDK・Webの互換性 |
| Vite+ | 本体・coreエイリアス・Vitest override・pnpm設定・契約生成 |
| OpenAI SDK | Core／Recordsの共有制約、HTTPクライアント・タイムアウト・例外境界 |
| uvとビルドバックエンド | 両Pythonプロジェクトの対応系列、`required-version`、`uv_build`、CI、Docker、監視 |
| Actions | 完全コミットSHAと上流タグ、リポジトリの許可済みSHA、`tools/check_notification_workflows.py`の固定値と拒否試験 |
| Android | Gradle Wrapper配布・チェックサム、KotlinとCompose Compiler、Compose BOMとMaterial 3、依存グラフ |
| コンテナ・直接取得CLI | 対象アーキテクチャ、固定ダイジェスト・チェックサム、署名、実際の読み込み元 |

依存の導入・更新に伴い、対応範囲のビルドと試験を通す。コンテナが変わる場合は完成イメージのSBOM、VEX、スキャン結果を照合し、期限付き受容は対象のダイジェストを確認する。
AGPなどの間接依存へ修正版の制約を設ける場合は実際の依存グラフで確認し、親依存の更新で制約が不要になった場合は撤去を検討する。

Recordsでは[Firebase Admin](https://pypi.org/project/firebase-admin/7.8.0/)が`httpx[http2]==0.28.1`を要求する。
DependabotでHTTPX 0.29への更新を解決できないため、RecordsのHTTPXに限り通常のマイナー更新を保留する。
パッチ更新、セキュリティ更新、Core側の更新は引き続き検査する。
Firebase Adminが制約を緩めたら、Recordsの`httpx<0.29`とDependabotのマイナー更新の除外を同時に見直す。

Records WebはDependabotのnpm更新でVite+本体、Vitest 5.1系と同じ版のUI、Ajvが使うfast-uri 4系を追跡する。
Vitestとfast-uriの版は[pnpmカタログ](https://pnpm.io/catalogs)に集約し、間接依存にも同じ指定を使う。
Vite+本体とVitest・UIは同じグループで提案する。Webの試験では、解決されたViteの実体がVite+の指定したcoreと一致し、VitestとUIの版が揃うことを確認する。
ViteのnpmエイリアスはDependabotが更新できない場合があるため、固定ツール監視にも残す。
別経路の更新後に同じDependabot PRが後続ダイジェストを吸収した場合は、必要に応じて既存PRを再評価または再作成し、更新後の差分を確認する。

Coreコンテナ用のuvはDebian 13の`dhi.io/uv`をダイジェスト固定し、DependabotのDHIレジストリ監視で追跡する。
ホストのuvは`setup-uv`によるチェックサム固定と`Release Tool Versions`によるAstral公式リリース監視を使う。
DHIカタログで対応する対象版が公開された時点で、ARM64マニフェストと実行結果を確認してコンテナ側を更新する。
[uv 0.14](https://github.com/astral-sh/uv/releases/tag/0.14.0)への移行ではCI・DHI・両ビルドバックエンドを0.14系に揃えた。
両プロジェクトのCLI制約はDependabot内蔵の0.13.7も使えるようにし、両版で同じlockからパッケージを作成できることを確認した。

### eMudhra／emSign中間CA侵害への対応（2026年10月21日）

証明書とホスト名の検証を維持し、各経路が実際に使う信頼集合を確認する。
CI・Records CI・Core／Records Releaseでは、checkout前の検証スクリプトを各ファイル内の
[YAMLアンカー](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#yaml-anchors-and-aliases)で共有し、各runnerで実行する。

| 経路 | 維持する検証 |
|---|---|
| Core／Recordsの外部HTTPS | アプリが選ぶcertifi、botocore同梱fallback、明示CAパスを別々に確認 |
| CI・ビルド | checkout前のOSストア、固定ツール設定、子プロセスへ渡すCAfileとCApath、Docker／BuildKitの実設定を確認 |
| 完成本番イメージ | OS既定、CApath、アプリcertifi、botocore fallbackの4系統を同じARM64イメージで検証。対象12件の拒否と正常3件の受理を各系統で確認し、結果をSBOMと同じ成果物に残す |
| CDKの補助Lambda | AWS管理ランタイムの配布状況を別途確認し、アプリのbundleの結果を流用しない |
| Android | アプリのOkHttp／CoilがHTTP送信前に対象の公開鍵を拒否する。SDK独自通信、ブラウザー、OS側失効の到達状況は個別に扱う |

DHIのランタイムには公式の修正済みCAを採用する。CApathのハッシュリンクが揃わないDHIイメージ向けに、固定した公式ビルダーでDebian標準の`update-ca-certificates --fresh`を使ってリンクを生成し、CAfile・アンカーと合わせて完成イメージに配置する。CApathを使うクライアントとの互換性を保つため、この処理を維持する。採用候補の公式ARM64ベースに有効なハッシュリンクが揃い、配置処理を外した完成イメージで上表の検証に通った時点で、処理の撤去を判断する。

TLSの接続障害、期限切れ、ホスト名不一致を対象証明書の拒否と取り違えない。
VPCのdefault security groupを制限するCDK補助関数はmanaged `nodejs26.x` を使う。署名付きアセット証跡はschema v3で補助関数のランタイムを検証し、旧schema v1（TLS Layer付き）とv2（Node.js 24）も照合できる。

各CAの実体・旧Layerの撤去判断・試験記録は[整理前の記録](https://github.com/pitekusu/shittim-chest/blob/d90665b0fc369b30f4960095bbb88dfa5bcc36ea/docs/15_GitHub・CI-CD詳細設計.md#emudhraemsign中間ca侵害への対応2026年10月21日)を参照する。

### Pythonの実行環境

Core／Recordsと配布・検証ツールはPython 3.15系を使う。パッチ版は `.python-version` と各ワークフロー、CoreのDHIはDockerfileの固定digestを参照する。対象のLambda Event FunctionsはCDKの `Runtime.PYTHON_3_15` を使い、実配信の適用はLambdaのランタイム情報で確認する。[AWSの正式対応](https://aws.amazon.com/about-aws/whats-new/2026/11/aws-lambda-python-315/)

ホストで使うuvは内蔵の配布一覧とチェックサムでPythonを取得する。uv 0.13.17でLinuxのx86-64とARM64のPython 3.15.3を取得できたため、暫定の配布一覧を撤去した。
ローカルで固定Pythonを取得できないときは、CIと同じ版のuvでリポジトリのルートから `uv python install` を実行する。
ソースSBOMの生成、完成ARM64イメージの証跡検証、Core ReleaseとProduction Deploy Guardは独立したPython 3.15.3の固定値を使う。これらの実行環境はコンテナと証跡の検証対象とし、通常の固定ツール監視はホスト用Pythonの参照先を照合する。

Python minorの更新では、両lock・ネイティブ依存・Lambda runtime・DHI・コンテナポリシーを揃える。両lockで `jiter` を含むARM64向けビルド済みwheelを解決し、完成イメージ、CDK、同一SHAのCIを検証する。
当時の配布・互換性調査は[整理前の記録](https://github.com/pitekusu/shittim-chest/blob/d90665b0fc369b30f4960095bbb88dfa5bcc36ea/docs/15_GitHub・CI-CD詳細設計.md#python-315への移行評価2026年10月14日)を参照する。

### 固定ツール監視

DependabotのActions更新は`uses:`を扱い、`with.version`、`driver-opts`、環境変数、直接取得CLIの固定値を網羅しない。
これらは`Release Tool Versions`が毎週と手動実行で確認する。

- `.github/tool-versions.json`の`tools`は配布物・チェックサム・署名主体の正本。
  `sources`はワークフロー/パッケージ管理設定の参照先であり、同じバージョンを複製しない。
- 通常CIはネットワークを使わず、固定値の形式と複数箇所の整合を検査する。
- 定期監視は公式リリースの安定版を、明示したPython/Node/uv/pnpm系列の中で比較する。系列変更を自動採用しない。
  Temurinは採用JDK系列の公式リリース、Android SDK PlatformとBuild ToolsはGoogleの正式配布一覧を確認する。
  Vite+のcoreは公式npm registryの安定版と比較し、カタログとlockのエイリアスが不一致なら拒否する。
  Dependabotに移したVite+本体・Vitest・fast-uriは追跡Issueの対象から外す。
- AWS Signerのインストーラーは`latest`配布物・署名・公開鍵のチェックサム差分だけを検出する。
  取得したツールの実行・インストール・署名鍵の自動交換はしない。
- TypeScriptは公式npmの安定版`latest`をIssue書き込み権限のないジョブの一時領域に取得する。
  `target`と`lib`に`ES2026`を指定して`Math.sumPrecise`を型検査し、共通CDKかRecords Webが移行前なら既存の追跡Issueへ載せる。
  コンパイラ未対応は実行サマリーに記載する。取得・検査に失敗した場合は未確認とし、追跡Issueを閉じない。
  型検査の結果をNode.jsやブラウザーの動作確認として扱わず、依存の固定版は自動更新しない。
- Git履歴は[Betterleaks v2](https://github.com/betterleaks/betterleaks/blob/v2.0.3/docs/v2_migration.md)で検査する。認証情報の外部照会と権限分析を無効にし、検出時はルール名・パス・行番号だけを表示する。
  標準ルールを継承し、追加の `filter` で既知の公開値と試験用の固定値を識別する。疑似データでも同じ設定を使い、報告の欠落・未完了・件数の不一致を不合格にする。
  公開チェックサムを誤検出した場合は、公式配布物のSHA-256を照合したうえで、
  対象ファイル・項目名・既知の値が全て一致する行だけを除外する。ECR Credential Helperの
  ARM64版0.12.0と0.13.0もこの範囲で扱い、別の値や他のファイルへの除外へ広げない。
- 固定ツールの更新候補は実行サマリーと通知Botが管理する単一Issueへ集約する。変化がなければ再投稿しない。
  全項目が確認済みで最新の場合だけIssueを閉じ、一部取得失敗を「最新」にしない。
- 終了値は最新`0`、更新候補あり`1`、取得/設定不正`2`。
  `main`限定で`contents: read`と`issues: write`を使い、書換え・自動マージ・AWS操作・配信開始はしない。

### GitHub Event Streamsの対応確認

`Release Tool Versions`の週次・手動実行で、[追跡Issue #1034](https://github.com/pitekusu/shittim-chest/issues/1034)が開いている間だけ、
[GitHub Event Streamsのイベント表](https://docs.github.com/en/integrations/how-tos/using-github-event-streams#event-types)と
[`gh event listen`の公式マニュアル](https://cli.github.com/manual/gh_event_listen)を照合する。
両方に掲載されたイベントの種類と発生条件から、次の3項目を個別に判定する。

- `main`のCI・Records CI・CodeQLの完了。PRの先端コミットに限った検査は除く。
- Records Release・Production Releaseの環境承認待ち。ランナーの空き待ちは含めない。
- 手動で開始した配信の実行完了。個別ジョブの完了だけでは判定しない。

新たに確認した項目を1件のコメントにまとめ、公式資料と確認時のCLI安定版を添える。
過去の`github-actions[bot]`のコメントを全ページ調べ、通知済みの項目は再投稿しない。
固定ツールの更新候補があっても照合を続ける。資料間の差は実行サマリーに残し、
取得失敗や一覧を読み取れない場合は未確認として実行を失敗させる。#1034の本文と状態は変更しない。

この通知は公式仕様の確認に限る。購読権限や対象SHA・実行ID・再実行回の照合は通常のCI・配信時に確認する。
確認のために本番配信を開始しない。配信前の`tools/check_release_ci.py`による同一SHAの検査と承認手順は維持する。

### 固定ツールの更新調査

公式配布の実体・署名・チェックサムを新旧で照合し、組み合わせと対象アーキテクチャを確認してから固定値を変更する。
未解決の更新は[固定ツールの追跡Issue](https://github.com/pitekusu/shittim-chest/issues?q=is%3Aissue+is%3Aopen+in%3Atitle+%E5%9B%BA%E5%AE%9A%E3%83%84%E3%83%BC%E3%83%AB)で確認する。
日付別の検証、Gradle配布ZIPの手動監査結果、採否の根拠は[整理前の記録](https://github.com/pitekusu/shittim-chest/blob/d90665b0fc369b30f4960095bbb88dfa5bcc36ea/docs/15_GitHub・CI-CD詳細設計.md)にある。

## 4. イメージと成果物の信頼性

### 配布ZIPの3世代保持

共有CDKアセットバケットのLambda配布ZIPは、Core・Recordsごとに**現行＋直近2種類**を残す。
同じキーの再アップロードは世代に数えず、使わない旧オブジェクトバージョンも削除する。
世代の順序はZIPの最新登録日時とするため、配信前に作られたZIPも直近の候補に含まれる。
本番CloudFormationが参照するキー・バージョンは常に保護し、Core補助LambdaのZIPはRecordsの世代数に含めない。
Recordsは配布ZIP内の`shittim_records/__init__.py`の存在で識別し、参照が外れた古いCore補助ZIPも除外する。
ZIPはVersionIdを固定し、S3のRange指定で末尾の最大1 MiBを取得する。
ファイル一覧を読み取れない場合に限り、同じ版の未取得の先頭部分を補って再判定する。
一覧はメモリ内で読み、ファイルを展開・実行・ログ出力しない。128 MiB超過、破損、
応答の版・範囲・バイト数の不一致では削除前に停止する。
計画と実行の各結果に、識別のために取得したバイト数（`classification_read_bytes`）と
対象ZIPの合計バイト数（`classification_candidate_bytes`）を記録する。
JSONテンプレート、Web配信アセット、ECRイメージ、利用者データはこの整理の対象外である。

`tools/prune_release_bundles.py`を、各リリースの配信・検証が成功した後に実行する。
共通の`production-release`排他内で、安定したRuntime/Applicationスタックと未実行変更セットがないことを確認し、
dry-runの計画ハッシュを再照合してから、正確なキーとVersionIdで削除する。
整理失敗はワークフロー上で失敗として示すが、検証済みの本番配信を巻き戻さない。
削除済み世代のZIPはS3から復元できない。保持範囲外の再配信には再ビルドが必要になる。

事前にReleaseIdentityへ、配信ロールごとの対象ZIPに限定した`DeleteObjectVersion`、
バケットのバージョン一覧・設定読取、両スタックの参照確認権限を反映する。
Records配信ロールには、分類のため同じZIP範囲だけの`GetObjectVersion`も許可する。
バケット削除、保持ロック回避、テンプレート削除の権限は追加しない。

```mermaid
flowchart TD
  source[固定SHA・ARM64ビルド条件] --> image[本番イメージ]
  image --> config[設定ダイジェスト]
  image --> manifest[マニフェストダイジェスト]
  image --> sbom[SBOM]
  sbom --> scan[Grype + 署名済みVEX]
  config --> risk[対象限定のリスク判定]
  scan --> risk
  manifest --> sign[署名・来歴証明]
  risk --> evidence[同一実行の配信証拠]
  sign --> evidence
```

本番イメージは固定SHAから共通のARM64パス・Docker出力形式で作る。
ビルドはDebian 13のPython `sfw-dev`で行い、同じディストリビューションのDHIからuv本体を取得する。
Pythonイメージが自動で包むのはpipのため、両方の凍結インストールで`sfw uv sync`を明示する。Firewall導入前のuvキャッシュとは別のIDを使う。
公開依存の取得にはSocket Firewall Freeを使い、APIキーを必要としない。完成ARM64の稼働検査では`sfw`とSocketのディレクトリが存在しないことを確認する。
[DockerのSocket Firewall対応](https://docs.docker.com/dhi/how-to/use/#use-socket-firewall-variants-to-monitor-package-installations)・[DHI uvのマルチステージ利用](https://hub.docker.com/hardened-images/catalog/dhi/uv/guides#use-in-a-multi-stage-dockerfile)
設定ダイジェスト（config digest）、SBOM、VEX、Grype、リスク結果を同一SHA・実行の成果物として照合する。
マニフェストダイジェスト（manifest digest）と設定ダイジェストは別物であり、一方から他方を推測しない。

PRの必須条件として固定された旧基準値や別実行との完全な設定ダイジェスト一致を要求しない。
例外承認を必要とする脆弱性だけ、本番イメージ種別、検出項目、実測の設定ダイジェスト、期限へ結び付ける。
同じ種別の独立ビルドには有限個のダイジェストを登録できるが、未登録のものは拒否する。
修正可能な高・重大の脆弱性は拒否し、残存リスクは検証済みVEXまたは期限付き承認だけを認める。
同じベースイメージでもベンダーのVEX判定は更新される。以前の「影響なし」がなくなった場合は、
過去のVEXや承認範囲の拡大で通さず、修正版のベースイメージと最新の検査結果を確認する。

### SBOM・VEX・期限付きリスク受容

CIとCore Releaseは、固定したDocker公式公開鍵でDHIのindexとARM64のattestation manifestを照合し、署名済みSPDX／OpenVEXを原本のまま保存する。
SPDXはScoutでも独立に検証する。検証ツールと配布物のチェックサムは固定する。
OpenVEXが複数の原本に分かれる場合は、すべての署名と同じARM64イメージへの結合を検証する。
CI・配信計画・配信前の再計算は検証記録に揃った全原本のハッシュを照合し、判定が矛盾する検出を抑制しない。
ネイティブDHIでは、ベースと完成イメージがともにDebian 13系のDHIであることを確認し、GrypeのDHIフィードで評価する。Debian用の派生VEXでDHIの検出を抑制しない。

提供元の `not_affected` を派生VEXに使う場合は、署名した原本から完全なバイナリPURL・版・実ファイルSHA-256による対応を確認する。
dpkgのSource名と版がともに省略される場合は、Debian Policyに従ってPURLと整合するバイナリのPackageとVersionを使う。この場合も、署名付きSPDXの同名・同版ノードからpackage verification codeと所有ファイル全体のSHA-256が一致する唯一のノードを選ぶ。[DebianのSource規則](https://www.debian.org/doc/debian-policy/ch-controlfields.html#source)

同名の別版、変更されたファイル、照合に必要な情報の欠落、矛盾する判定では適用しない。Debianの `no-dsa` とtracker URLだけでは非影響の根拠にならない。
原本、比較用inventory、完成SPDX、対応レポートと入力ハッシュを保存し、配信前に派生VEXとレポートの再計算が一致することを確認する。

GrypeのDBキャッシュには版・OS・UTC日付を用いる。キャッシュがあっても `db update` の成功を要求し、実スキャン、署名済みVEXの取得、ARM64での再検証を行う。
Grypeが `ignoredMatches` を省略した場合は、抑制0件として生の検出結果を評価する。[Grypeの出力仕様](https://github.com/anchore/grype/blob/v0.124.0/grype/presenter/models/document.go#L16-L20)
PR CIとCore Releaseのジョブサマリーには、完成ARM64イメージの未加工GrypeレポートからDB作成時刻、DHI提供元データの取得時刻、VEX適用前の検出一覧を表示する。
時刻はそれぞれ `descriptor.db.status.built` と `descriptor.db.providers.dhi.captured` をUTCで表示し、取得できない項目は `Unavailable` と表示する。
検出したパッケージのCPUは[Grypeの `artifact.architecture`](https://github.com/anchore/grype/pull/3917)を使う。
`matches` の全件をCPU別に数え、明細には検出ID・重大度・パッケージ名・導入版・CPUを並べる。
CPUが不明な検出も `Unavailable` として残し、ランナーやイメージのCPUから補わない。
[ジョブサマリーの容量制限](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#adding-a-job-summary)に合わせて、明細は先頭1,000件まで表示する。
一覧は診断用で、原本の保存、署名済みVEXの検証、リスク判定には全件を使う。
CIとCore Releaseは `docker image save` 内のconfig実体をSHA-256で測定し、配信時はECR manifestの `config.digest` と一致させる。
ビルドで使うbytecode・時刻・ファイルなどの再現性に関わる設定はDockerfileとコンテナ検証で管理する。

修正可能なHigh／Criticalは原則不合格。未修正リスクの承認は、該当項目、パッケージと実測config digest、根拠、期限、削除条件を `security/container-risk-acceptance.json` へ記録する。
ベンダー修正済みでスキャナーDBへの反映だけが遅い場合は、公式の修正版と実イメージのSBOMを照合する。
期限はUTCの最終有効日までで、承認日から最大90日とする。登録できるdigestはイメージ種別ごとに最大4個。
正式修正・新しい検出・パッケージやdigestの変更・期限到達で再評価する。
同じ系統でも別digestや別イメージへ承認は広げない。対象が解消した承認は削除する。

ネイティブDHIの検出にはGrypeの完全な `DHI-` 識別子とバイナリパッケージ名を使い、対応するCVEを根拠に記載する。
DHI固有の識別子を使う受容は、Debian 13系DHIフィードのdebで修正版が示されていないHighに限る。別のフィードやCritical、修正可能な検出、未登録の識別子・パッケージ・実測config digestは拒否する。

PR #939の[完成ARM64のSBOM・署名付きVEXとTLS 60件](https://github.com/pitekusu/shittim-chest/actions/runs/50023880193/artifacts/17102076500)、
[Grype原本とVEX適用結果](https://github.com/pitekusu/shittim-chest/actions/runs/50023880193/artifacts/17101252477)を
[更新前の検査](https://github.com/pitekusu/shittim-chest/actions/runs/50022441851)と同じGrype 0.122.1・同じDBで比較した。
Python 3.15.3を維持し、完成イメージの97パッケージのうちlibc6、libexpat1、libsqlite3-0、libuuid1の版が変わった。
libc6 `2.41-12+deb13u6+dhi1` でCVE-2026-146838が解消し、署名付きVEXも修正済みを示す。
Criticalと修正可能なHighは0組。残るHighは9件のCVEに対応する17組で、影響あり9組、調査中8組。
事前承認に基づき、実測config `sha256:9d4f1092440c0e04b25a35e001b7a654ad79cda257e64aeb1231c8b4a739187c` に限り従来どおり2026年12月21日09:00（日本時間）まで受容する。
修正版の公開、VEX判定や検出内容の変更、期限到達で再評価する。

[ビルダーのARM64版](https://hub.docker.com/hardened-images/catalog/dhi/python/images/python%2Fdebian-13%2F3.15-sfw-dev/sha256-52fdaf71318e884cb2ede6af2e37283dd2bd2ff43074438537fc753e25ea20b2/vulnerabilities)には、
2026年12月17日時点でPerlのModule::Loadに関する[CVE-2026-151128](https://security-tracker.debian.org/tracker/CVE-2026-151128)と[CVE-2026-151129](https://security-tracker.debian.org/tracker/CVE-2026-151129)のCriticalがあり、DHIで修正版の記載はない。
ビルド手順でModule::Loadに外部入力を渡す箇所はなく、完成イメージのファイル一覧にPerlの実行ファイルと対象モジュールはない。ビルダーの修正状況は次のDHI更新で再確認する。

PR #943の[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/50077658911/artifacts/17126014400)と
[Grype原本・VEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/50077658911/artifacts/17126673594)を上記のPR #939と照合した。
97パッケージの版、同じDBでの検出87組、署名付きVEXの判定が一致し、TLS検査60件が成功した。
Criticalと修正可能なHighは0組。事前承認に基づき、修正版のないHigh 17組（9 CVE、影響あり9組・調査中8組）を
実測config `sha256:4a871297d7c7f61a5bb712a8782c7402c31c0edf66022baee6cda35027954a29` に限り、従来の2026年12月21日09:00（日本時間）まで受容する。
各パッケージの根拠と再評価条件は `security/container-risk-acceptance.json` に記録する。

PR #958の[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/50560995298/artifacts/17338264296)と
[Grype原本・VEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/50560995298/artifacts/17338119923)をPR #943と照合した。
97パッケージの版は同じで、TLS検査60件が成功した。Grype 0.122.1の12月19日版DBではSQLiteのHigh 2組とMedium 2組が加わり、全体で91組となった。
新たなHighはSQLite FTS5の[CVE-2026-154739](https://security-tracker.debian.org/tracker/CVE-2026-154739)と[CVE-2026-154740](https://security-tracker.debian.org/tracker/CVE-2026-154740)。
署名付きVEXは影響ありとし、修正版の記載はない。Coreでは利用者提供のSQLやSQLiteファイルを処理する経路を確認していない。
Criticalと修正可能なHighは0組。事前承認に基づき、修正版のないHigh 19組（11 CVE、影響あり11組・調査中8組）を
実測config `sha256:f23fb9f278c416810ec149d154269a140392b789d1af5377449a88c83bb81dfb` に限り、従来の2026年12月21日09:00（日本時間）まで受容する。
修正版の公開、VEX判定・検出内容・入力経路の変更、期限到達で再評価する。

PR #972の[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/50702381567/artifacts/17397206006)と
[Grype原本・VEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/50702381567/artifacts/17397266345)を[更新前の検査](https://github.com/pitekusu/shittim-chest/actions/runs/50699359452)と照合した。
完成イメージの97パッケージのうちaiohttp、boto3、botocore、openaiの版が変わり、TLS検査60件が成功した。
Grype 0.122.1の12月20日版DBで検出91組の識別子・対象パッケージの版・重大度・修正状況と署名付きVEXの判定が一致した。
Criticalと修正可能なHighは0組。修正版のないHigh 19組（11 CVE、影響あり11組・調査中8組）を事前承認に基づき、
実測config `sha256:d939fb0c7c16c8d5886d4dd2db716e8255f72091c11875020ae42b05f29d6e8e` に限り2026年12月28日09:00（日本時間）まで受容する。
次の週次更新までの7日間に限定し、修正版の公開、VEX判定・検出内容・入力経路・イメージの変更、期限到達で再評価する。

PR #988の[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/51067549100/artifacts/17550462443)と
[Grype原本・VEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/51067549100/artifacts/17551771755)をPR #972と照合した。
実測configと97パッケージの版は同じで、TLS検査60件が成功した。Grype 0.122.1の12月22日版DBで
Criticalと修正可能なHighは0組、VEXによる抑制は0組だった。検出されなくなったsetuptools・wheel系8組と
libexpat1の1組を受容から削除した。残るHigh 10組の対象と期限（2026年12月28日09:00）は変えていない。

PR #990の[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/51299042575/artifacts/17647937153)と
[Grype原本・VEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/51299042575/artifacts/17648403317)を[更新前の検査](https://github.com/pitekusu/shittim-chest/actions/runs/51295951515)と比較した。
Python 3.15.3の実行用イメージを更新し、97パッケージのうち7件の版が変わった。TLS検査60件が成功した。
Grype 0.122.1の同じ12月23日版DBで検出は29組から22組に減り、新規検出、Critical、修正可能なHigh、VEXによる抑制はいずれも0組だった。
`libsqlite3-0` の `3.46.1-7+deb13u2+dhi9` でCVE-2026-154739とCVE-2026-154740の解消を確認し、両方の受容を削除した。
残るHigh 8組（6 CVE）のうち7組は署名付きVEXでも影響あり。残り1組の[CVE-2026-146837](https://security-tracker.debian.org/tracker/CVE-2026-146837)は
署名付きVEXが `libc6` の `2.41-12+deb13u6+dhi3` を修正済みとする一方、Grypeは修正版を示さず検出しているため調査中とする。
事前承認に基づき8組を実測config `sha256:363b6116ca7a511a2578972ec77a87ec87cd13b75323a5bf77d0c9625b928134` に限り、従来の2026年12月28日09:00（日本時間）まで受容する。
検出・VEX判定・入力経路・イメージの変更または期限到達で再評価し、解消した項目は削除する。

PR #997の[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/51618334090/artifacts/17781647823)と
[Grype原本・VEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/51618334090/artifacts/17782115855)を確認した。
実測configは `sha256:4be547edd14aff35618a636b8cf411edb2c5b0125d65592a8059499df663c7f7` で、TLS検査60件が成功した。
PR #990からSyftの97パッケージ中、`libsqlite3-0` だけが `3.46.1-7+deb13u2+dhi10` に変わった。
12月24日版DBで旧SBOMをGrype 0.122.1と0.124.0、新SBOMを0.124.0で照合した。いずれも20組でCritical・Highは0組、VEXによる抑制も0組だった。
旧SBOMでもHighが消えたため、以前の8組の受容を削除した。イメージ更新で8組を修正したとは判断しない。
[ビルダーのARM64版](https://hub.docker.com/hardened-images/catalog/dhi/python/images/python%2Fdebian-13%2F3.15-sfw-dev/sha256-5234e706b871d408b2b37063c94068111bec362ef3e9324422c17e4c30fab356/vulnerabilities)には
aclのHigh 2件（CVE-2026-54369、CVE-2026-54370）が残る。DHIに修正版の記載はなく、完成イメージにlibaclは含まれない。

PR #1018の[Core配信計画](https://github.com/pitekusu/shittim-chest/actions/runs/51933322516)と
[本番の署名検証済み成果物](https://github.com/pitekusu/shittim-chest/actions/runs/51637936687/artifacts/17788604472)のARM64 manifestは
`sha256:03048eb579493297f5e0125171b6845e1e9691e9324dfe615d149837f1fb285f` で一致した。
本番のSBOMをGrype 0.124.0の2026年12月26日版DBで再検査し、VEX適用前後とも29組、Criticalと修正可能なHighは0組だった。
修正版の記載がないHighは `libsqlite3-0` の `3.46.1-7+deb13u2+dhi10` に対する
[CVE-2026-159452](https://osv.dev/vulnerability/DHI-r2jz-vr6c-vjax-e4dc) 1組。
CoreはDynamoDBを使い、利用者提供のSQLiteファイルやFTS5索引を検索する経路は確認されていない。
事前承認に基づき、実測config `sha256:5f144e551f58dc67d1f459a77ce012f3deae29765b3448954069b414be74606e` に限り
2027年1月2日09:00（日本時間）に失効する7日間の受容を記録した。

PR #1021でDiscordのお知らせ画像を同梱した後の[ARM64イメージのSBOM](https://github.com/pitekusu/shittim-chest/actions/runs/51961301333/artifacts/17917047036)と
[Grypeの検出結果](https://github.com/pitekusu/shittim-chest/actions/runs/51961301333/artifacts/17916922611)を照合した。
VEX適用前後とも29組、Criticalと修正可能なHighは0組で、Highは同じ版のSQLiteに対する
[CVE-2026-159452](https://security-tracker.debian.org/tracker/CVE-2026-159452)の1組だけだった。
SQLiteの利用経路に変更はなく、事前承認に基づき実測config
`sha256:ca5514b8eed36dd90dda51b4edb33005fa5bf2a776f180ed4f058fec0afa3a48` を加えた。失効日時は同じ。

PR #1023でリンクプレビューを有効にした[ARM64イメージのSBOM](https://github.com/pitekusu/shittim-chest/actions/runs/51984417685/artifacts/17926685546)と
[Grypeの検出結果](https://github.com/pitekusu/shittim-chest/actions/runs/51984417685/artifacts/17926531202)を照合した。
VEX適用前後とも29組で、Criticalと修正可能なHighは0組。同じ版のSQLiteのHigh 1組が残った。
SQLiteの利用経路に変更はなく、事前承認に基づき実測config
`sha256:3ccf89d45d55c5ba64cce250f4055d6bb1de00c9bcee5806709f66c8dc848ee3` を加えた。失効は2027年1月2日09:00（日本時間）のままとする。

PR #1041の[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/52655527667/artifacts/18200184426)で
`libsqlite3-0` の `3.46.1-7+deb13u2+dhi12` とTLS検査60件の成功を確認した。
[CVE-2026-159452の修正](https://github.com/docker-hardened-images/catalog/commit/3cedf34a6d04bf7908a18ef29b8ae2aa2cbe29b9)はdhi11に含まれ、署名付きVEXは12月29日15:22 UTCに修正済みと判定した。
[Grype 0.124.0](https://github.com/pitekusu/shittim-chest/actions/runs/52655527667/artifacts/18200818477)が同日00:23 UTCに取得したDHIデータには修正版の記載がなく、VEX適用前後とも28組でCriticalは0組、Highはこの1組だった。
旧3件のconfigを外し、事前承認に基づき実測config `sha256:b0b8d41a16360dd5b289b9974f79daca97bebc8c26dc058b9b5c1180dc38f07c` に限り、従来の2027年1月2日09:00（日本時間）まで受容する。DB更新で検出が解消したら削除する。
[ビルダーのlibacl1](https://hub.docker.com/hardened-images/catalog/dhi/python/images/python%2Fdebian-13%2F3.15-sfw-dev/sha256-018efa53ca344d5784aad0f10cf8bd067d7c870c17d2d4de53b27d8ee9dd59e1/vulnerabilities)にはHighが2件残るが、完成イメージのSBOMに同パッケージはない。

PR #1039でCoreのPython依存を更新し、[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/52656854199/artifacts/18202111609)と
[Grypeの原本・VEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/52656854199/artifacts/18201547474)を再確認した。
TLS検査60件が成功し、SQLiteの版とVEXの修正済み判定は同じ。Criticalは0組、Highは同じ1組だった。
事前承認に基づき、対象を今回実測したconfig `sha256:651f6d28b0a79057f86dd7dcaf183f1d6600f83b14cfe3c0555bf2a0a0569737` に置き換えた。失効日時と削除条件は変えていない。

PR #1054の[完成ARM64のSBOMと署名付きVEX](https://github.com/pitekusu/shittim-chest/actions/runs/52941096028/artifacts/18319098286)と
[Grype原本とVEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/52941096028/artifacts/18320151816)を照合した。
12月31日版DBではSQLiteの検出が解消し、以前の受容を削除した。TLS検査60件は成功した。
VEX適用前後とも41組、Criticalは0組、Highは[同じDHI勧告](https://osv.dev/vulnerability/DHI-iyni-mwu4-yrar-sdob)の3組。
`libssl3t64`、`openssl`、`openssl-provider-legacy` の `3.5.10-1~deb13u1+dhi1` が対象で、DHIの修正版の記載はない。
[CVE-2026-72896](https://security-tracker.debian.org/tracker/CVE-2026-72896)についてCoreにCCMを直接設定する経路は見つからず、
事前承認に基づき実測config `sha256:958b8f2cb5d5558638d0539ac26291a87e0a5ff95cff7e35cc32ffc4969c5e4d` に限って
2027年1月7日09:00（日本時間）まで受容する。修正版・利用経路・検出・イメージの変更時に再評価する。

PR #1056でDHI Python 3.15.3のビルド用と実行用を更新した。
[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/53074811905/artifacts/18374828625)で
[SQLiteの修正](https://github.com/docker-hardened-images/catalog/commit/08b6c19c61c2937fc66fdbbcdae758012491ff3b)を含む `libsqlite3-0` の `3.46.1-7+deb13u2+dhi13` と、
[OpenSSLの修正](https://github.com/docker-hardened-images/catalog/commit/efd6982218a06b00f9eda1801bb4abf5997c5eb7)を含む上記3パッケージの `3.5.10-1~deb13u1+dhi2` を確認した。TLS検査60件が成功した。
署名付きVEXはCVE-2026-72896を引き続き `affected` と判定した。
[Grypeの原本とVEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/53074811905/artifacts/18374649259)はともに41組で、Criticalは0組、Highは同じ勧告の3組。修正版の記載はない。
Coreの利用経路に変更はなく、事前承認に基づき受容対象を実測config `sha256:9fdc464ec98837998cdf60116b888197d2e7c38582050ea49761601c90a7c361` のみに変更した。
失効は2027年1月7日09:00（日本時間）のままとし、検出が解消した時点で受容を削除する。

PR #1057の[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/53099162474/artifacts/18386021248)と
[Grype原本とVEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/53099162474/artifacts/18385287691)を照合した。
上記と同じ版のOpenSSLの3組がHighで、適用前後の検出は各41組、Criticalは0組、修正版の記載はない。TLS検査60件が成功した。
[OpenSSLの勧告](https://openssl-library.org/news/vulnerabilities-3.5/#CVE-2026-72896)とCoreの通信経路を確認した。追加したDiscord連携でCCMを直接設定しない。VEXの `affected` 判定を維持する。
事前承認に基づき、対象を今回の実測config `sha256:268470dbfb5537ea077141c942af0f6533c15f7011f28655539bde4ec4a5c61a` だけに置き換えた。
失効は2027年1月7日09:00（日本時間）のままとし、検出解消時に削除する。

PR #1058のメインチャット対応でイメージが変わったため、[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/53107921720/artifacts/18388976653)と
[Grype原本とVEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/53107921720/artifacts/18389381116)を照合した。
2027年1月1日00:22 UTCのDHIデータで各41組、Criticalは0組、Highは上記と同じOpenSSLの3組。修正版の記載はなく、署名付きVEXの `affected` 判定を維持する。
TLS検査は60件成功した。今回の変更は起動元と通話の照合であり、CCMを直接設定する処理は追加していない。
事前承認に基づき実測config `sha256:9359914f15b159e8eb61f45434f3e6ea6c01b54a6ba0d7c94a7bc42122cf7032` のみに変更した。
失効は2027年1月7日09:00（日本時間）のままとし、検出解消時に削除する。

PR #1059の初回起動の修正でイメージが変わったため、[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/53119173624/artifacts/18392544164)と
[Grype原本とVEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/53119173624/artifacts/18393561572)を照合した。
2027年1月1日00:22 UTCのDHIデータで両方とも41組、Criticalは0組、Highは同じOpenSSLの3組。Grypeに修正版の記載はなく、署名付きVEXは `affected` のまま。
TLS検査は60件成功した。受付での同期呼び出しを削除した変更で、CCMを直接設定する経路は追加していない。
事前承認に基づき、実測config `sha256:5eb830e2c82eda4cba9a152b68387e49f1a6773b3514c7910a582b1b73598aaa` のみに切り替えた。
失効は2027年1月7日09:00（日本時間）から延長せず、検出解消時に削除する。

PR #1060のメインチャット招待の追加でイメージが変わったため、[完成ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/53127034383/artifacts/18397105598)と
[Grype原本とVEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/53127034383/artifacts/18395654766)を照合した。
2027年1月1日00:22 UTCのDHIデータで両方とも41組、Criticalは0組、Highは同じOpenSSLの3組。Grypeに修正版の記載はなく、署名付きVEXは `affected` のまま。
TLS検査60件が成功した。署名済みInteractionへの応答とボタンの検証の変更で、CCMを直接設定する経路は追加していない。
事前承認に基づき、実測config `sha256:ebcc457b2cf6625fa78614997c0d75c94370cfaa72d51f9b9f103dfdad238a56` のみに切り替えた。
失効は2027年1月7日09:00（日本時間）から延長せず、検出解消時に削除する。

PR #1062の定時放送への切替で完成イメージが変わったため、[ARM64のSBOM・署名付きVEX・TLS検査](https://github.com/pitekusu/shittim-chest/actions/runs/53226791790/artifacts/18435519619)と
[Grype原本とVEX適用後の結果](https://github.com/pitekusu/shittim-chest/actions/runs/53226791790/artifacts/18436427011)を再確認した。
[修正を取り込んだ](https://github.com/docker-hardened-images/catalog/commit/efd6982218a06b00f9eda1801bb4abf5997c5eb7) `3.5.10-1~deb13u1+dhi2` の3パッケージで、2027年1月1日20:22 UTC更新のDHIの署名付きVEXはCVE-2026-72896を `fixed` と判定した。
同日00:22 UTC取得のGrypeのDHIデータは適用前後とも41組、Criticalは0組、Highは同じ3組で修正版の記載がない。検査では `fixed` を `not_affected` に変換しない。
TLS検査60件が成功し、CoreにCCMを直接指定する処理の追加はない。
事前承認に基づいて実測config `sha256:dfa1d18acd48f1f60a9a84d98ab94923caf6c193a9585d15c8881b59c537c39f` のみに切り替え、2027年1月7日09:00（日本時間）の失効を維持する。再検査で解消した場合は受容を削除する。

`fault-test` イメージと強制停止・復旧訓練は明示的なRuntime検証に限る。
現在のリスク判定では、設定ファイルと実測したconfig digest、検出項目、UTC期限を照合する。Python 3.15.2への移行時に承認した15組の内訳と期限は[PR #791の受容記録](https://github.com/pitekusu/shittim-chest/blob/d90665b0fc369b30f4960095bbb88dfa5bcc36ea/docs/15_GitHub・CI-CD詳細設計.md#python-3152の完成arm64イメージの受容)を参照する。

日付別のスキャン結果と承認の根拠は[整理前の記録](https://github.com/pitekusu/shittim-chest/blob/d90665b0fc369b30f4960095bbb88dfa5bcc36ea/docs/15_GitHub・CI-CD詳細設計.md#4-イメージと成果物の信頼性)を参照する。

## 5. 本番配信

### 共通の工程

```mermaid
flowchart TD
  start[対象SHA・権限・既存状態を確認] --> plan[ビルド・署名・変更セット作成]
  plan --> evidence[配信マニフェストと証拠を固定]
  evidence --> approve[production環境の承認]
  approve --> verify[証拠・対象・変更セットを再検証]
  verify --> deploy[承認済み変更セットを実行]
  deploy --> smoke[構造スモーク確認]
  smoke --> cleanup[未実行変更セットの後片付け]
  cleanup --> finish[安全を確認してロック解除]
```

手動ワークフローは`main`の固定SHAを使う。CoreはRuntimeConfigのバージョンも入力する。
Core／Records Releaseは共通スクリプトで、固定したmain SHAに対するCI・Records CI・CodeQLの
最新run／attemptを確認する。対象はmainのpush・手動・定期実行であり、PRの同名チェックは採用しない。
10個の必須チェック名とCodeQLの4言語を全件照合し、未完了・失敗・キャンセル・欠落・重複を不合格とする。
workflowとjobの一覧は全ページを取得する。既存の承認後の証拠照合と同一SHAのRecords→Core順序は維持する。

整形・型検査とPython、Web、インフラの試験はこのCI結果で判定し、配信時には再実行しない。
配信ジョブでは本番の入力でCDKを合成し、配信物をビルドする。Records Webのビルド前後の検査と依存監査、
署名・ダイジェスト・SBOMの照合、変更セットの検証、配信後の確認は引き続き配信ジョブで行う。

開始前にOIDCのリポジトリ識別情報、必須mainチェック、CodeQL、非公開設定のメタデータ、
スタック、残存変更セット、ロック、Runtimeの稼働状況を確認する。
環境への配信承認は利用者が許可した範囲内で実施する。

### Records配信

配信マニフェストのスキーマv4は、東京のStateful/Applicationとバージニア北部のEdge変更セット、
Lambdaバンドルのハッシュ、再現可能なWeb ZIPのハッシュ、公開ホスト名を同じ`main` SHAへ結び付ける。
Lambdaのbase64 SHA-256は既定値のないCloudFormationパラメーター、変更セット、マニフェスト、
公開Lambdaバージョンへ一貫して渡し、計画時と配信時の両方で照合する。

1. Records Python/Web成果物とStateful → Application → Edgeの変更計画を固定する。
2. 元Runtimeスタックから`RuntimeConfigVersion`を読み、`vNNNN`を検証してApplicationへ渡す。
3. 一時アップロードバケットの正確なS3オリジンをEdgeへ渡す。
   公開ホスト名は本番CORSオリジンと完全一致させ、マニフェストにも固定する。
4. 承認後に変更を配信し、Application/Edgeのパラメーターと公開オリジンを照合する。
5. 匿名の`GET /api/v1/admin/prompts`が401と`private, no-store`を返す等の構造確認を行う。

モバイル認証は匿名の`GET /api/v1/auth/mobile/session`と`POST /api/v1/auth/mobile/logout`について、
401・`private, no-store`・Bearer challengeを確認する。tokenを渡さないためセッションの作成・削除は行わない。
App Linksの実機確認はAndroid配布工程で別に実施し、Release smokeで実Discordログインを開始しない。

Androidの議論開始は専用Lambdaを配信しても初期無効とする。同一SHAのRecords→Core公開後にのみ有効化し、実投稿・有料生成を通常smokeへ追加しない。
Records Applicationの既存開始フラグ・投稿先は`UsePreviousValue`で維持し、初回だけ無効／未設定を明示する。
開始フラグ変更は公開Lambda versionの更新へ結び付ける。投稿先の変更は無効化→変更→再有効化の順で行い、非公開設定を説明・ログへ出さない。

変更セットは次の条件で扱う。

| 対象 | 受理する条件・処理 |
|---|---|
| 作成/更新の区分 | 作成前のスタック状態から決め、`CREATE`/`UPDATE`としてマニフェストへ固定。`DescribeChangeSet`から推測しない |
| 実行対象 | `CREATE_COMPLETE / AVAILABLE`のみ |
| 変更なし | `FAILED / UNAVAILABLE`かつ変更なしと判定できる場合、正常な処理不要として記録し、承認待ち前に削除 |
| 変更のないスタックの安定状態 | `CREATE_COMPLETE`、`UPDATE_COMPLETE`、`UPDATE_ROLLBACK_COMPLETE`、`IMPORT_COMPLETE` |
| 終了保護 | 各スタックの更新または変更不要の確認直後に明示的に有効化し、再取得で`true`を確認してから次へ進む |

CDKを介さず変更セットを直接実行するため、CDKメタデータだけを実際の終了保護の証拠にしない。
`ROLLBACK_COMPLETE`は受理せず、初回作成失敗の後始末は[運用手順](17_運用保守・監視・障害対応設計.md)に従う。

Webは配信直前にZIPの署名/ハッシュと固定SyftによるSBOMハッシュを再検証する。
CI用の`records-code-splitting.json`はbuild出力に保持してJS予算・ルート分割を検証し、公開用ZIPからだけ除外する。
規約・ポリシー・削除申請・デザインシステムの固定4 HTMLも同じ署名済みZIPから配信し、通常入口・App Linksファイルと合わせてキャッシュ無効化と前版復元へ含める。公開HTMLの前版がない初回の復元は、認証・スクリプト・外部リンクを含まない固定の準備中HTMLへ置換する。通常入口の前版の有無によらず、公開ページではセッション照会を発生させない。既存の読込・書込権限で対応し、公開4 HTMLの削除権限は追加しない。
[Discord同期視聴](31_Discord同期視聴設計.md)は独立ビルドで、固定したSDKパッチ・Zodの版・ログ出力・番組実体を検査する。Records CIのWeb試験では固定版のuvで視聴APIのテスト用プロセスを起動する。視聴のAPIと番組の変更はWeb試験にも含める。番組表はSchedulerの時刻と専用番組の読取対象にも使うため、インフラ検査とRecordsの配信対象に含める。配信後は公開素材のRange応答と内容、非公開の動画・字幕への静的アクセスの拒否、存在しない視聴セッションのメディア取得の401、旧操作経路の410を確認する。非公開ファイルはWebの公開ZIPへ含めない。
公開ZIPには `index.html`、`activity/index.html`、ハッシュ付き `assets/`、`.well-known/assetlinks.json`、利用規約・プライバシーポリシー・削除申請・デザインシステムのHTMLを含める。
ハッシュ付きアセットを先に配置し、`index.html` を最後に更新する。CloudFrontでは通常入口、App Linksファイル、公開4ページとActivityの経路を無効化する。5ページの末尾なし・末尾 `/`・末尾 `/index.html` の計15経路を無効化・スモーク・復元の対象とする。Activityの初回復元も準備中HTMLを使う。埋込制限、動画・字幕・ポスターのRange、視聴APIの400と401も確認する。
過去のハッシュ付きアセットは即削除しない。公開後のスモークが失敗した場合は、直前のバージョン付き
`index.html`を戻して再無効化する。回復はLambdaエイリアス、S3オブジェクトバージョン、
CloudFront無効化を使い、Archiveや親愛度レコードを削除しない。

Lambdaのネイティブ依存は、配信先のPython minorに対応する `aarch64-manylinux_2_28` 向けのビルド済みwheelをハッシュ付きで解決する。
x86_64の実行環境で得たPillow等のネイティブ拡張を混入させない。
プロンプトの有効参照先の初回作成、アップロード、画像生成、親愛度リセットは配信処理では行わない。
匿名の疎通確認では、セッションの200と`no-store`、`Set-Cookie`なし、記録一覧の401も確認する。
OAuth開始は状態の書込を伴うため自動実行しない。Records配信ではECRへの登録やFargateビルドを行わない。

### Core配信

同じSHAの最新の完了済みRecords Releaseを選ぶ。その最新試行が失敗なら、過去の成功へ戻って選び直さない。
GitHubの完了フィルターは反映が遅れる場合があるため、実行一覧をSHAで絞り、取得した実行の状態から完了を判定する。
最新の選定は更新時刻、実行ID、試行番号で固定する。
実行ID/試行番号、署名主体、ソースダイジェスト、マニフェストを検証し、RecordsマニフェストをCoreの証拠へ同梱する。
配信側でも再検証し、ホスト名は各処理がそのマニフェストから直接読む。
シークレットマスクで消える可能性があるジョブ間出力や変更可能なリポジトリ変数へ依存させない。

Coreのplanとdeployでは、OIDCで引き受けたロールのアカウントとECRの宛先を照合してから、
SHA-256と版を固定したAmazon ECR Credential Helperを対象ホストの`credHelpers`に設定する。
同じホストの古い`auths`は取り除き、`AWS_ECR_DISABLE_CACHE=true`で認証トークンのディスク保存を防ぐ。
planではDHIへのログイン前に設定し、deployでは署名の再検証前に設定する。Dockerで直接ログインするのは取得元のDHIだけである。

承認前のplanでは、同じランナーで独立した処理を並列に進める。各組の全処理が終了するまで待ち、1件でも失敗すれば次の組へ進まない。

- 古い変更セットの回収では、4スタックの一覧と対象ARNをすべて検査してから、スタック別に削除可否を再確認し、削除後の一覧を取り直す。
- AWSの事前検査は4スタックの安定状態と未実行の変更セットを確認した後、署名とECR、Inspector、SSM、コスト監視の4組を並列に確認する。
- DHIはインデックスの署名とARM64の対象を確認してから、SPDXと全VEXの原本を合計最大8並列で検証する。
  すべて成功した場合だけ、VEXをマニフェストのダイジェスト順に記録する。
- SyftはベースイメージとECRへ登録した本番イメージを並列に解析する。両方が成功してからSPDXの検査とVEXの適用判定に進む。

Coreは本番イメージを再ビルドし、同じ実行のダイジェスト・署名・脆弱性判定を確認する。
ECRが`ACTIVE`を返しても、Inspectorの検出内容がまだ反映されていない場合がある。
署名前にリポジトリとイメージダイジェストを固定し、[Inspectorの絞り込み条件](https://docs.aws.amazon.com/inspector/v2/APIReference/API_FilterCriteria.html)で取得した有効なパッケージの検出結果を、[ECRの拡張スキャン結果](https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_DescribeImageScanFindings.html)と照合する。
検出ARN・重大度・脆弱性IDが一致しなければ再取得する。`ACTIVE`で両方とも空なら同じスキャンで再度確認する。

1. Grype・VEXの判定後に初回の照合を行い、Notationでイメージの署名を検証する。
2. 検出結果の反映に時間がかかる場合に備え、Lambdaの配布物と未実行の変更セットを準備し、来歴とSBOMに署名する。
   変更セットの作成はStatefulとRuntime、続いてOperationsとCostGovernanceの2件ずつとする。
   作成直後にARNをスタック別に保存してから状態を照会する。4件をまとめて各ARNと入力値を照合し、失敗時は同じ実行・試行の未実行分を回収する。
3. 脆弱性証明への署名直前に、同じイメージの署名状態・ECRの検出結果・Inspectorの検査状態と検出結果を取り直す。
   両方で新たな検出が一致した場合も、この時点の結果で証明を作る。照合できなければ署名を止め、未実行の変更セットを回収する。

初回と署名直前で再試行の上限を共有する。同じスキャンで確認済みの0件は署名直前にもう一度照合し、固定の待ち時間は追加しない。
スキャンが変わった場合は0件の確認をやり直す。配信直前にも署名済みの件数と検出内容のハッシュを再照合する。
参照成果物を追加する前に既存一覧を保存し、差分から今回の来歴・SBOM・脆弱性証明を各1件特定する。
固定版の`actions/attest`はOCIへの送信時にDockerの`auths`を読むため、署名とGitHubへの登録を担当する。
3件すべてのbundleについて対象リポジトリ・ダイジェスト・証明種別を照合し、既存の固定版`regctl`で各原本をOCI参照成果物として登録する。
planと承認後のdeployは、それぞれのランナーでNotationによるイメージ署名の検証を行う。
両方で`tools/verify_release_image_attestations.sh`を使い、来歴・SBOM・脆弱性証明を
`gh attestation verify --bundle-from-oci`で並列に検証する。過去の参照成果物は削除しない。
3件すべての終了を待ち、1件でも失敗したら該当する証明の種類を記録して配信を止める。

planでは署名用と配信マニフェスト用の脆弱性判定が一致することを確認し、3件の検証が成功してからマニフェストを作る。
deployでは承認済みマニフェストのイメージを対象に3件を再検証し、すべて成功してからAWSの最新の検査結果と変更セットを再照合する。
再照合が成功したら、配信ロックを原子的に取得して署名済み変更セットだけを固定順で実行する。
構造スモークはスタック、ECSタスク数、候補イメージ、Image Admission、メモリアルURLの設定を確認する。
実際のDiscord討論やOpenAI生成は別の受入操作である。

### スキーマとロックの収束

| 判定段階 | 必須条件・処理 |
|---|---|
| 事前確認 | 制御レコード11件が現行または直前スキーマで均一。不明・混在は拒否 |
| ロック取得 | 直前スキーマの場合、ロックと全件の現行化を同じトランザクションで行う |
| 候補Runtimeの適用確認 | スタックが安定し、サービスが正確な候補イメージを参照すれば現行スキーマを維持 |
| 旧Runtimeのまま | 安定した旧構成と確認できた場合、制御レコードを直前スキーマへ一括で戻す |
| 状態が曖昧 | ロックを保持し、追加調査へ進む |

スキーマの前後・移行有無・ロック判断だけを本文なしの証拠に残す。
後片付けの成功で元の配信失敗を成功へ変えない。
ReleaseIdentity更新、失敗したワークフローの再実行、手動CloudFormation配信は通常配信へ暗黙に含めず、原因と副作用を確認して判断する。

## 6. 定期実行と秘密情報の保護

| ワークフロー | 頻度 | 役割 |
|---|---|---|
| Infrastructure Drift | 毎週火曜 | Core 5/Records 3スタックの構成差分を検出。自動修復なし |
| Dependency Graph | 毎週火曜・Android変更時 | Core・Records・Webフォント生成のPython依存一覧を照合し、Androidの解決済み依存をGitHubへ送信 |
| Release Tool Versions | 毎週水曜 | 固定ツールの更新候補を通知し、Event Streamsの対応状況を確認 |
| Discord Security Digest | 毎日 | セキュリティ情報を補助通知 |
| Discord通知 | 対象イベント発生時 | PR/対象ワークフローの状態を補助通知 |

Infrastructure DriftのCore・Recordsの読み取り用認証では、AWS SDKのリクエストに `aws-client-timeout-ms: 10000` を指定する。
無応答時の待ち時間を抑え、認証の `retry-max-attempts: 3` とAction全体の60秒制限を維持する。スタック検出本体と配信の認証は対象外とする。

Dependency Graphでは、Core・Records・Webフォント生成の3プロジェクトの全依存グループをfrozenでCycloneDX 1.5へ出力し、
各lockfileとの一致を検証したうえで、和集合をGitHubのSPDX内のPython依存と比較する。
パッケージとして導入しないフォント生成プロジェクトのvirtual rootも、名前・版・唯一のrootという同じ条件で検証する。
RecordsからCoreへのローカル参照は、比較に含めたプロジェクトのパス・名前・版が一致する場合だけ認める。
不足・余分な依存は失敗とし、反映待ちは最大5回・60秒間隔とする。API取得にも時間制限を設け、
比較失敗時も取得済みのCore・Records・Webフォント生成・GitHubのSBOMを保持する。mainが進んだ場合は比較を破棄する。

Androidは`gradle/actions/dependency-submission`で依存解決結果を送信し、Dependabot alertsとsecurity updatesの対象にする。
送信は`main`限定の専用jobに`contents: write`を与え、PRのコードへ書込権限を渡さない。
Gradleの直接依存は更新PRの対象になるが、推移的依存だけの警告では親依存や制約の更新が必要になる場合がある。

### 生徒募集の名簿

名簿の正本は [専用ブランチのJSON](https://github.com/pitekusu/shittim-chest/blob/student-gacha-roster/data/student-gacha/blue_archive_characters_with_npcs.json) とする。
`main` の同じパスには移行時の形式検査用データを残す。定期実行・配信は専用ブランチのデータを使う。
[キャラクター一覧](https://bluearchive.wikiru.jp/?cmd=read&page=%E3%82%AD%E3%83%A3%E3%83%A9%E3%82%AF%E3%82%BF%E3%83%BC%E4%B8%80%E8%A6%A7)の星1で入手欄に◇がある場合はレアリティ3とする。
[NPC一覧](https://bluearchive.wikiru.jp/?cmd=read&page=NPC%E4%B8%80%E8%A6%A7)のキャラクターと衣装替えはレアリティ0とし、
シッテムの箱所属のアロナとプラナをレアリティ0から除外する。既存のレアリティ4は保持する。
NPC一覧で別名の後にクリックして開く伏せ字がある場合、画像と名前の両リンクのページ名・タイトルが
伏せ字内の括弧付きの名前と一致し、同じ所属のNPCとして登録済みのときだけ、既存の名前を維持する。
別名を追加したり、伏せ字から新たに登録したりしない。一致を確認できない場合は更新を止める。
名前に「水着」を含むキャラクターは、登録済みの行も含めて次回の照合で除外する。
取得や構造の検証に失敗した場合、既存名簿を保護して終了する。

[Student Gacha Roster Update](https://github.com/pitekusu/shittim-chest/actions/workflows/student-gacha-roster-update.yml)
は2026年12月16日（日本時間）の初回手動実行を起点に、15日ごとに名簿を照合する。
GitHub Actionsは毎日09:17（日本時間）に起動して経過日数を判定する。対象日は12月31日、1月15日、1月30日、2月14日と続く。
対象外の日は日付判定だけで終了する。起動が遅延・欠落した場合は履歴を確認し、必要に応じて
`main` の Run workflow から当日分を実行する。手動実行は次回予定を変更しない。
旧端末の `shittim-student-gacha-roster.timer` は併用しない。

照合結果は実行の Summary に件数と追加・削除・変更した名前、所属、レアリティの前後を表示する。
★4に関する差分は件数だけを出す。既存の生徒を一覧で確認できない場合やプレイアブルからNPCへの降格では、
更新を止めて[運用先のDiscordに通知する](21_GitHub・Discord通知運用設計.md)。
改名を推測しない。旧名と新名の同一性を確認し、抽選時の除外記録を照合してから、
`main` の `data/student-gacha/confirmed-renames.json` に旧名をキー、新名を値とする対応をPRで登録する。
旧名が除外済みなら、新名でも除外を維持できるまで登録しない。名簿更新処理に除外記録の変更権限は与えない。
画像APIの判定による除外は引き続き[生徒募集の抽選時](11_Discord詳細設計.md)に適用する。

`student-gacha-roster` は履歴の強制上書きと削除を禁止し、更新者をこのリポジトリ専用の非公開GitHub Appに限定する。
環境 `student-gacha-roster-update` は `main` だけに許可し、変数 `ROSTER_APP_CLIENT_ID` と
secret `ROSTER_APP_PRIVATE_KEY` を設定する。差分がある場合だけContents書き込み用の短期トークンを発行する。
更新対象は通常ファイルの名簿JSON 1件だけとし、更新前のコミットとblob、更新後の内容を照合する。
専用ブランチのコードは実行しない。名簿データの更新ではアプリのPRを作成せず、AndroidビルドやCodeQLを起動しない。

更新側から再利用ワークフロー `student-gacha-roster-publish.yml` に、検証済み名簿のSHA-256と実行中の
`main` のコミットを渡す。配信ジョブではこの `main` に対する既存の必須CIとCodeQLの成功を確認し、
専用ブランチを読み直して名簿の形式・内容が一致することを検証する。GitHub Appの鍵は渡さない。
`student-gacha-roster` 環境も `main` に制限し、`STUDENT_GACHA_ROSTER_RELEASE_ENABLED=true` で有効にする。
ReleaseIdentityの名簿専用ロールで、バージョニング済みの非公開バケット内の既存名簿1件に限り条件付きで更新する。
新規環境の初期データ登録は定期更新から切り離し、比較元を取得できない場合は停止する。
直前版と照合し、変更時は前のバージョンと確認済み改名をメタデータに保存する。
指定版と現行版のチェックサムと内容を読み戻してから、Summaryに本番との差分を出し、Recordsの通知関数を同期呼び出しする。

Wikiとの比較に差分がなくても配信状態と通知結果を照合する。配信・通知で失敗した場合は履歴と実際の投稿を確認し、
原因を解消して `main` から再実行する。同一データの再書き込みと送信済みの通知は省略する。
配信だけを再開するときは `Student Gacha Roster Release` に現在の `main` のコミット `expected_sha` と
専用ブランチの名簿のSHA-256 `expected_digest` を指定する。
ネットワークを使わない形式検証には `python -m tools.update_student_gacha_roster --check --roster FILE` を使う。
専用素材を読むコードや権限の変更を含む追加では、素材の準備と同一SHAのRecords・Coreの配信を済ませてから名簿を配信する。
CoreとRecordsのコード配信には既存の本番承認を適用する。

正確な時刻・対象・権限は[ワークフロー定義](https://github.com/pitekusu/shittim-chest/tree/main/.github/workflows)、
通知の挙動は[通知運用設計](21_GitHub・Discord通知運用設計.md)を正とする。
ソース取得は`persist-credentials=false`、権限はジョブ単位で最小化する。
信頼できないPRのコードへAWS資格情報、本番環境の秘密、DHI資格情報を渡さない。
成果物には保持期限を設定し、取得後にダイジェスト・スキーマ・SHAを再検証する。
アテステーションURLの公開サマリーでは、公開リポジトリ所有者を意図せずマスクしない。

## 実装への入口

| 対象 | 実装 |
|---|---|
| Core配信 | [release.yml](https://github.com/pitekusu/shittim-chest/blob/main/.github/workflows/release.yml) |
| Records配信 | [records-release.yml](https://github.com/pitekusu/shittim-chest/blob/main/.github/workflows/records-release.yml) |
| 証拠の検証 | [release_supply_chain.py](https://github.com/pitekusu/shittim-chest/blob/main/tools/release_supply_chain.py)、[records_release_manifest.py](https://github.com/pitekusu/shittim-chest/blob/main/tools/records_release_manifest.py) |
| ロック・スキーマ | [control_records.py](https://github.com/pitekusu/shittim-chest/blob/main/tools/control_records.py) |

## 公式資料確認記録

以下は設計時の確認記録であり、文書整理による再確認を示さない。

| 確認日 | 対象 | 公式資料 | 設計への反映 |
|---|---|---|---|
| 2026-08-14 | GitHub Actions security | [安全な利用](https://docs.github.com/en/actions/reference/security/secure-use) | 固定参照・権限・信頼できないPRの分離 |
| 2026-08-14 | GitHub Environments | [デプロイ環境](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) | 本番承認の境界 |
| 2026-08-14 | GitHub OIDC for AWS | [AWS向けOIDC](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws) | 短期資格情報 |
| 2026-08-14 | Artifact attestations | [成果物の証明](https://docs.github.com/en/actions/concepts/security/artifact-attestations) | 来歴・SBOMの証拠 |
| 2026-09-17 | CodeQL | [コンパイル言語の解析](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/manage-your-configuration/codeql-for-compiled-languages) | Kotlinはmanual buildでの対応確認後に接続 |
| 2026-12-15 | ECR認証 | [AWS Signer](https://docs.aws.amazon.com/signer/latest/developerguide/image-signing-steps.html)・[Credential Helper](https://github.com/awslabs/amazon-ecr-credential-helper#configuration) | 対象ホストの認証とキャッシュ無効化 |
| 2026-12-15 | OCI参照成果物 | [actions/attest](https://github.com/actions/attest/blob/1e69f48acb82d1966a394da916b4c1698aa569d6/src/attest.ts)・[regctl artifact put](https://regclient.org/cli/regctl/artifact/put/)・[gh attestation verify](https://cli.github.com/manual/gh_attestation_verify) | 署名したbundleの登録と再検証 |
