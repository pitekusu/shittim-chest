export interface SystemHistoryEntry {
  readonly updatedAt: string;
  readonly summary: string;
  readonly sourceUrl?: string;
}

// 日本時間の新しい順。配信確認前は記入日時、確認後は deploy の完了日時と実行URLを載せる。
export const systemHistory: readonly SystemHistoryEntry[] = [
  {
    updatedAt: "2027-01-03T00:21:22+09:00",
    summary:
      "Discordの /tv で、番組の登録前から次回の放送予定日時が分かるようになりました。放送30分前には待機画面が番組のサムネイルに切り替わります。",
  },
  {
    updatedAt: "2027-01-02T23:21:48+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/53308290703",
    summary:
      "Discordの /tv に「アロプラ安倍ちゃんねる」第1回を追加しました。放送中は途中から参加でき、終了後はアーカイブで最初から見られます。",
  },
  {
    updatedAt: "2027-01-02T10:48:47+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/53230525033",
    summary:
      "メインチャットの /tv で通話なしで定時放送とアーカイブを見られます。放送3分前に参加ボタン付きでお知らせします。アロナとプラナの3D表示を本編と同じセル画調に統一しました。",
  },
  {
    updatedAt: "2027-01-02T01:28:27+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/53164746042",
    summary:
      "「アロプラ安倍ちゃんねる」で、Discordの本人確認を許可していても入室できないことがある問題を修正しました。",
  },
  {
    updatedAt: "2027-01-01T20:52:27+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/53133419926",
    summary:
      "メインチャットで一人が /tv を実行すると、同じ通話の全員が「参加」で視聴できます。認証と再生の同期も改善しました。",
  },
  {
    updatedAt: "2027-01-01T19:01:04+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/53121706762",
    summary:
      "久しぶりに /tv を使ったときも視聴画面を開けるよう、通話の確認を入室時にまとめました。通話に参加してから「もう一度接続」を押すと、そのまま入り直せます。",
  },
  {
    updatedAt: "2027-01-01T17:18:04+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/53110947644",
    summary:
      "通話に参加したまま、メインチャットで /tv を実行して「アロプラ安倍ちゃんねる」を開けるようにしました。同じ通話の人と一緒に視聴できます。",
  },
  {
    updatedAt: "2027-01-01T16:08:01+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/53103524068",
    summary:
      "Discordのボイスチャンネルで「アロプラ安倍ちゃんねる」を一緒に見るための画面と /tv を追加しました。ホストの再生・一時停止・シークが全員に反映され、音量と日本語字幕は各自で選べます。",
  },
  {
    updatedAt: "2026-12-31T00:27:58+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52778482110",
    summary:
      "「？？？」の「動画を見る」から、アロプラ安倍ちゃんねるのクリスマス特別編「枕元に置けないプレゼント」（4分06秒）を視聴できます。",
  },
  {
    updatedAt: "2026-12-29T16:43:25+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52473653280",
    summary: "3Dと現行版の動画で、プラナとアロナの脚がスカートを突き抜ける問題を修正しました。",
  },
  {
    updatedAt: "2026-12-29T14:15:47+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52453741405",
    summary:
      "「アロプラ安倍ちゃんねる」を3Dでも見られます。3人を好きな角度から眺めたり、一人にカメラを寄せたりできます。動画はフルHDに統一し、動画と3Dのどちらでも現行版と旧版を聴き比べられます。",
  },
  {
    updatedAt: "2026-12-29T13:00:18+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52444009441",
    summary:
      "「？？？」の3Dビューアで、アロナ、プラナ、安倍晋三が登場する「アロプラ安倍ちゃんねる」のオープニング動画を再生できます。画質はフルHDと4Kから選べます。",
  },
  {
    updatedAt: "2026-12-29T11:31:21+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52432265698",
    summary:
      "利用規約を公開し、プライバシーポリシーとデータ削除の案内を更新しました。ログイン前に、AIへ送る情報や議論の公開範囲を確認できます。",
  },
  {
    updatedAt: "2026-12-28T02:36:36+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52144912427",
    summary:
      "「？？？」の3Dビューアで安倍晋三を選べます。歩く、おじぎなど9種類の動きに合わせて、表情やネクタイ、照明も変えられます。",
  },
  {
    updatedAt: "2026-12-28T00:04:17+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52125763697",
    summary:
      "Web版の「親愛度の変化」では、3人の切手に絵入りの消印で点数の増減を示します。スマホでは切手を選ぶと、その人の感想を読めます。",
  },
  {
    updatedAt: "2026-12-27T22:50:27+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52117234463",
    summary:
      "「？？？」の3Dビューアにプラナが加わりました。3世代のアロナと切り替えて、表情やヘイローの変化を見比べられます。",
  },
  {
    updatedAt: "2026-12-27T16:51:03+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52076372852",
    summary:
      "Web版の投票では、封筒の印で差出人を見分けられるようにしました。最終決定の便箋は、勝者の署名と印で結びます。",
  },
  {
    updatedAt: "2026-12-27T15:34:18+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52068307550",
    summary:
      "Web版の投票で、3人が普段の呼び方で宛名を書くようになりました。封筒はクジラ、折鶴、朱の角印を押した和紙で留めています。",
  },
  {
    updatedAt: "2026-12-27T14:00:43+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52059093006",
    summary:
      "議論の一覧に時刻で変わる空を、一覧と便箋に勝者の署名と印を添えました。読み込みが終わるまでページをめくり続けます。",
  },
  {
    updatedAt: "2026-12-27T12:14:31+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52048294128",
    summary:
      "Web版の投票から再生バーを外しました。3通の封筒が自動で開き、勝者の印が付きます。途中で封筒を選ぶとすぐに結果が分かり、対応する投票理由に下線が付きます。",
  },
  {
    updatedAt: "2026-12-27T11:48:31+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52045526023",
    summary:
      "「？？？」から、ログインせずに3世代のアロナを見比べられます。初代から始まり、3代目では高精細な立ち絵を動かしたり、表情やヘイローを選んだりできます。",
  },
  {
    updatedAt: "2026-12-27T11:39:15+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52044415795",
    summary:
      "Web版の「投票」では3通の封筒を順に開き、最後に勝者の印が付きます。一票ずつ開き直したり、投票理由と採点の内訳を読み比べたりできます。",
  },
  {
    updatedAt: "2026-12-27T11:14:37+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/52041953703",
    summary:
      "Web版で画面の準備に時間がかかるときも、「議論の記録」ではページがめくれ、生徒図鑑では索引箱の札が順に上がります。",
  },
  {
    updatedAt: "2026-12-27T03:08:24+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51986354050",
    summary:
      "Discordの生徒図鑑、モモトーク、メモリアルロビーのリンクに議事録の表紙が表示されます。",
  },
  {
    updatedAt: "2026-12-27T02:15:01+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51979952851",
    summary:
      "Web版の「3人の意見」で、一人ずつ初回意見と最終案を続けて読めます。スクロールすると、話者の顔と名前が切り替わります。「最終決定」は挿絵を大きくし、勝者の筆跡で本文から署名までを一枚の便箋にまとめました。",
  },
  {
    updatedAt: "2026-12-27T00:04:31+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51964134293",
    summary:
      "Discordのお知らせに、アカシアの木のロゴとプラナ、安倍晋三、アロナが並ぶ「Notice」の画像が付くようになりました。",
  },
  {
    updatedAt: "2026-12-26T23:41:13+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51961794351",
    summary:
      "Web版の「議論の記録」を日付別の目録に刷新しました。長い質問と3人の意見を読みやすくし、ダークモードは墨色に揃えました。読み込み中はページが一枚ずつめくれます。",
  },
  {
    updatedAt: "2026-12-26T19:14:47+09:00",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51932401382",
    summary:
      "Discordで最初の議論依頼に応答が間に合わないことがあったため、受付のメモリを384 MBから512 MBに戻しました。",
  },
  {
    updatedAt: "2026-12-26T17:15:56+09:00",
    summary:
      "Web版の生徒図鑑を議事録と同じ紙面の色に揃え、図鑑を開くときの待ち時間を短くしました。読み込み中は索引箱から三色の札が順に上がり、取得したカードの枚数が分かります。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51919501573",
  },
  {
    updatedAt: "2026-12-26T03:08:02+09:00",
    summary:
      "議事録や集計を読み込むときに、サーバーが同時に処理できるリクエストを4件から8件に増やしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51825830591",
  },
  {
    updatedAt: "2026-12-26T02:32:24+09:00",
    summary:
      "Web版の「いろいろな記録」で、各欄の読み込みが終わってから勝利回数を起点に数字やグラフが動くようにしました。混雑時には取得できなかった集計だけを自動で一度読み直します。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51821477192",
  },
  {
    updatedAt: "2026-12-26T01:49:07+09:00",
    summary:
      "Web版の「いろいろな記録」で、ダークモードの背景をメモリアルロビーと同じ墨色に揃えました。見出しや本文、集計日時も同じ配色で表示します。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51816037026",
  },
  {
    updatedAt: "2026-12-26T01:25:22+09:00",
    summary:
      "Web版のメモリアルロビーで、入室が確認できると封を開く前から封蝋に「S」のロゴが現れます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51813125954",
  },
  {
    updatedAt: "2026-12-26T00:38:55+09:00",
    summary:
      "Web版の「いろいろな記録」を開くと、勝数と円弧、親愛度のハート、依頼回数と概算費用のグラフが上から順に約3秒で伸びます。操作を始めるとすぐに集計結果が表示されます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51807208232",
  },
  {
    updatedAt: "2026-12-25T23:44:20+09:00",
    summary:
      "Web版の「いろいろな記録」で、3人の勝数と親愛度を見比べやすくしました。ページの先頭から依頼回数や概算費用にも直接移れます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51800637741",
  },
  {
    updatedAt: "2026-12-25T13:58:10+09:00",
    summary:
      "Web版のモモトークで、質問者を名前で探したり、質問数順に並べたりできるようになりました。会話の最後に写真とその週の親愛度トップが登場し、ハートが2つ浮かびます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51726987830",
  },
  {
    updatedAt: "2026-12-25T02:22:55+09:00",
    summary:
      "Discordの議論受付に割り当てるメモリを512 MBから384 MBに減らしました。議事録の配信時には、まずZIPの末尾だけを読み、古いファイルの整理に伴う転送量を抑えます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51632219902",
  },
  {
    updatedAt: "2026-12-25T02:09:54+09:00",
    summary:
      "アカシアの木陰に集まる3人の蔵書印を描き直しました。紺の表紙や暗い紙には白藍、明るい紙には濃紺で、共有画像と新しい記念画像にも同じ印を使います。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51630111691",
  },
  {
    updatedAt: "2026-12-25T01:47:41+09:00",
    summary:
      "メモリアルロビーで記念画像と便箋の上端を揃えました。デザインシステムで3人の筆跡を見比べられます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51625919241",
  },
  {
    updatedAt: "2026-12-25T01:47:41+09:00",
    summary: "Web版のビルドに使う Node.js を 26.15.1、Vite+ を 1.12.0 に更新しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51625919241",
  },
  {
    updatedAt: "2026-12-24T19:20:27+09:00",
    summary:
      "Web版のメモリアルロビーで手紙の本文幅を広げ、長い手紙を少ないスクロールで読めるようにしました。アロナの手紙は「アロナより」、プラナの手紙は「プラナ」で結びます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51562860052",
  },
  {
    updatedAt: "2026-12-24T16:25:43+09:00",
    summary:
      "Web版のメモリアルロビーで、アロナとプラナの手紙をそれぞれの筆跡と便箋で読めるようにしました。安倍晋三の手紙は、毛筆の署名と朱印を添えた金罫の通知書です。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51534041996",
  },
  {
    updatedAt: "2026-12-22T22:54:33+09:00",
    summary:
      "新しい記念画像の右下に、アカシアの蔵書印と達成日を添えました。表紙や共有画像でも、英字ロゴの「SHITTIM」と「ARCHIVE」の両端を揃えました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/51073106015",
  },
  {
    updatedAt: "2026-12-22T01:44:03+09:00",
    summary: "Web版とAndroid版で、日時や集計期間に添えていたタイムゾーンの注記を省きました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50847574020",
  },
  {
    updatedAt: "2026-12-22T01:25:12+09:00",
    summary:
      "Web版のメモリアルロビーで、目次から紺の表紙が広がり、封を開くと便箋が舞い上がるようにしました。封蝋の「S」も型押しに変えました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50843558700",
  },
  {
    updatedAt: "2026-12-22T00:57:33+09:00",
    summary:
      "ログインで議事録が開くときも、ログアウトで閉じるときも、入口と同じ組み紐付きのしおりが紙と一緒に動きます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50838281255",
  },
  {
    updatedAt: "2026-12-22T00:08:10+09:00",
    summary:
      "Web版で議事録を開く間は、水色、ピンク、紫のしおりが順に動きます。ログイン画面ではランダムに選んだ1枚が顔を出します。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50828315714",
  },
  {
    updatedAt: "2026-12-21T23:32:33+09:00",
    summary:
      "Web版と配信基盤の型定義をES2026にそろえ、画像ビューアの型検査とAndroid版の詳細画面の検証を強化しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50821388974",
  },
  {
    updatedAt: "2026-12-21T23:32:33+09:00",
    summary: "Androidのアプリアイコンと起動画面を、Web版と同じ生成りに濃紺の「S」に変更しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50821388974",
  },
  {
    updatedAt: "2026-12-21T20:30:26+09:00",
    summary: "メモリアルロビーの入室画面から上の見出しを外し、封書と宛名、案内を中央に揃えました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50789497929",
  },
  {
    updatedAt: "2026-12-21T19:41:36+09:00",
    summary: "Web版のタブのアイコンを、生成りの地に濃紺の「S」を描いたライト版に変更しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50781174887",
  },
  {
    updatedAt: "2026-12-21T03:03:44+09:00",
    summary:
      "メモリアルロビーで、封書を開いて記念画像と手紙を一緒に楽しめるようにしました。過去の思い出は縦の一覧から相手・完成年月・回数で探せます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50657090618",
  },
  {
    updatedAt: "2026-12-21T03:03:44+09:00",
    summary:
      "「シッテムの箱の装丁」で、封筒やアイコンに使う円形の「S」を紺地と生成りで見比べ、原図と小型版を保存できるようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50657090618",
  },
  {
    updatedAt: "2026-12-20T23:20:00+09:00",
    summary:
      "サービス状態確認に、要確認の件数と内訳がひと目で分かる円グラフを加えました。広い画面では全体の状態と各サービスの詳細を並べて確認できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50635560130",
  },
  {
    updatedAt: "2026-12-20T18:59:14+09:00",
    summary:
      "プロンプト管理の原稿欄で、スクロール位置を紙面になじむ青灰のつまみで示すようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50609744923",
  },
  {
    updatedAt: "2026-12-20T18:01:37+09:00",
    summary:
      "ログイン画面とシステム構成から「シッテムの箱の装丁」を開けます。新旧の画面を見比べたり書体や配色を試したりできます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50604032523",
  },
  {
    updatedAt: "2026-12-20T16:57:35+09:00",
    summary:
      "ダークモードで入退室の挨拶に影が残る不具合を直し、アカウントメニューの色をユーザー情報の紙面に揃えました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50598356237",
  },
  {
    updatedAt: "2026-12-20T16:13:19+09:00",
    summary:
      "Web版のナビゲーションを紺の布表紙で統一しました。プロンプト管理、システム構成、ユーザー情報の紙面は、ログイン画面と同じ生成りと墨色に揃えました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50594495157",
  },
  {
    updatedAt: "2026-12-20T10:16:18+09:00",
    summary:
      "生徒募集でサーバーの図鑑に初めて加わる生徒や衣装の画像に「New」が付きます。DiscordでもWeb・Androidの生徒図鑑でも確認できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50563119428",
  },
  {
    updatedAt: "2026-12-20T03:01:19+09:00",
    summary:
      "Web版の左下にある「ユーザー情報」「ログアウト」のメニューが、ライトモードとダークモードに合わせて色を切り替えるようになりました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50519901657",
  },
  {
    updatedAt: "2026-12-20T02:25:15+09:00",
    summary:
      "Web版のプロンプト管理で、複数の本文の変更行を反映前にまとめて確認できるようにしました。変更履歴は月ごとに並び、過去の版と現在の版を比較できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50515863023",
  },
  {
    updatedAt: "2026-12-19T22:53:56+09:00",
    summary:
      "Web版のシステム構成を整理しました。広い画面ではモデルと実行環境を見開きに並べ、更新履歴に通し番号を付けました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50494590805",
  },
  {
    updatedAt: "2026-12-19T22:29:37+09:00",
    summary: "共有リンクの画像を、蔵書印を添えた紺の布表紙にしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50492342506",
  },
  {
    updatedAt: "2026-12-19T21:32:49+09:00",
    summary:
      "Web版のアイコンから「ユーザー情報」と「ログアウト」を選べるようにしました。ユーザー情報では、Discordでログインしたときのユーザー名・表示名・サーバーのニックネームと、参加を確認した日時を見開きで読めます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50486840673",
  },
  {
    updatedAt: "2026-12-19T20:26:08+09:00",
    summary:
      "Web版のブラウザータブに「シッテムの箱 議事録」を先頭に表示し、アイコンをアカシアの蔵書印にしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50480769726",
  },
  {
    updatedAt: "2026-12-19T19:51:28+09:00",
    summary:
      "Web版の左メニューに蔵書印を添え、今開いている項目をしおりと太字で示すようにしました。広い画面ではメニューを本文に近づけ、ログアウトを利用者名の下に揃えました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50477455048",
  },
  {
    updatedAt: "2026-12-19T16:27:59+09:00",
    summary:
      "Web版のプライバシーポリシーに、データの保存期間を比べられる早見表を加えました。データ削除の申請では、メールに書く内容を確認し、宛先と件名をコピーできます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50459028633",
  },
  {
    updatedAt: "2026-12-19T14:43:24+09:00",
    summary:
      "Web版でログインすると議事録の布表紙が開き、蔵書印と英語の挨拶が現れます。ログアウトすると同じ表紙が閉じます。演出はそれぞれ約4秒で、端末の設定で動きを省けます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50449548666",
  },
  {
    updatedAt: "2026-12-19T09:31:39+09:00",
    summary:
      "Web版のログイン画面を布張りの議事録のようにしました。ログイン前にもライトモードとダークモードを選べます。切り替えると、画面が徐々に明るく、または暗くなります。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50417516264",
  },
  {
    updatedAt: "2026-12-18T01:29:17+09:00",
    summary:
      "Web版とAndroid版の概算費用で、DynamoDBとS3の金額と割合を「その他AWS」から分けました。AWSの費用を続けて比較できるように、OpenAIは最後に表示します。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50099700363",
  },
  {
    updatedAt: "2026-12-18T01:29:17+09:00",
    summary:
      "Android版でWi-Fi接続中に生徒図鑑を開くと、獲得済みの全カードのサムネイルと原本をバックグラウンドで保存します。1枚ずつ開かずにオフラインで閲覧できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50099700363",
  },
  {
    updatedAt: "2026-12-18T00:22:48+09:00",
    summary:
      "OpenAIの期間合計が95ドルに達すると、シッテムの箱Botが充電切れをお知らせします。次の26日午前9時まで、DiscordとAndroid版に議論の受付再開までの日数を表示します。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50085085274",
  },
  {
    updatedAt: "2026-12-18T00:22:48+09:00",
    summary:
      "Android版の生徒図鑑で、保存済みの一覧と画像をすぐに表示します。アプリを開き直しても、オフラインで閲覧できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50085085274",
  },
  {
    updatedAt: "2026-12-17T20:18:50+09:00",
    summary:
      "Web版のビルド環境をVite+ 1.11に更新し、依存パッケージやソースコードの検査に使うツールも更新しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50038148553",
  },
  {
    updatedAt: "2026-12-17T20:18:50+09:00",
    summary:
      "Android版の生徒図鑑で、スワイプすると同じ生徒の2枚目以降も順に表示され、そのまま次の生徒の画像へ進めるようになりました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/50038148553",
  },
  {
    updatedAt: "2026-12-16T23:02:41+09:00",
    summary:
      "生徒募集の名簿を更新すると、シッテムの箱BotがDiscordのメインチャットで、新しい生徒や改名、レアリティと所属の変更をお知らせします。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49812623458",
  },
  {
    updatedAt: "2026-12-16T23:02:41+09:00",
    summary:
      "Android版のモモトークで質問者と会話を見やすくしました。再生中も文字の位置がずれず、一時停止して読み返せます。右下には集計時に親愛度が最も高かった参加者が表示されます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49812623458",
  },
  {
    updatedAt: "2026-12-16T23:02:41+09:00",
    summary:
      "生徒募集の名簿を15日ごとにWikiと照合し、追加や所属・レアリティの変更をGitHub Actionsで確認できるようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49812623458",
  },
  {
    updatedAt: "2026-12-16T23:02:41+09:00",
    summary:
      "Android版の生徒図鑑で、画像をスワイプして切り替えたときに画面が一瞬暗くなる問題を修正しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49812623458",
  },
  {
    updatedAt: "2026-12-16T23:02:41+09:00",
    summary:
      "Android版の生徒図鑑で、画像の右上から横向きの全画面表示に切り替えられます。画像は端まで切れずに収まり、全画面のまま左右にスワイプして見比べられます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49812623458",
  },
  {
    updatedAt: "2026-12-16T23:02:41+09:00",
    summary:
      "Android版の生徒図鑑で、画像を開いたまま左右にスワイプして前後のカードへ移動できます。アニメーションは画像をタップして一時停止・再生できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49812623458",
  },
  {
    updatedAt: "2026-12-16T23:02:41+09:00",
    summary:
      "Android版の生徒図鑑で、絞り込みや並び順を保ったままカード表示とリスト表示を切り替えられます。同じ生徒のカードは、その生徒をタップして見比べられます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49812623458",
  },
  {
    updatedAt: "2026-12-14T23:38:42+09:00",
    summary:
      "WebとAndroidの概算費用で、OpenAIの利用額をモデル別・トークン区分別に確認できます。Webの生徒図鑑では、Tabキーを続けて押したときの移動を改善しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49309509407",
  },
  {
    updatedAt: "2026-12-14T23:38:42+09:00",
    summary:
      "討論用のPythonを3.15.3に更新し、Webの一覧表示やAndroidの画像読み込み・通知に使うライブラリも更新しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49309509407",
  },
  {
    updatedAt: "2026-12-14T20:43:22+09:00",
    summary:
      "生徒図鑑で絞り込みや並べ替えの候補を開いても、見出しやカードの位置がずれないようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49276228222",
  },
  {
    updatedAt: "2026-12-14T19:07:19+09:00",
    summary:
      "生徒図鑑で、イラストを大きく並べるカード表示と、学校や獲得日を見比べるリスト表示を選べます。絞り込みを解除しても、表示形式と並び順はそのままです。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49259834356",
  },
  {
    updatedAt: "2026-12-13T22:42:23+09:00",
    summary:
      "メモリアルロビーでは入室の確認中から封書が現れます。確認にかかった時間を入室演出に含め、初回の読み込みも軽くしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49115876901",
  },
  {
    updatedAt: "2026-12-13T20:42:42+09:00",
    summary:
      "パソコンの左メニューに縦書きの題字を加え、現在地を水色の帯で示しました。Tabキーで「本文へ移動」を選べます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49104430525",
  },
  {
    updatedAt: "2026-12-13T18:19:28+09:00",
    summary:
      "モモトークで文字が増えても、読みかけの文の改行位置が動かないようにしました。ページを移動しても同じ見た目と配置でナビゲーションを使えます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49091020007",
  },
  {
    updatedAt: "2026-12-13T17:13:43+09:00",
    summary:
      "モモトークの会話画面を刷新しました。週の集計時に親愛度が最も高かった参加者が右下に登場します。会話を一時停止し、冒頭や続きへ移動できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49085094348",
  },
  {
    updatedAt: "2026-12-13T14:18:56+09:00",
    summary:
      "メモリアルロビーで、親愛度を達成した相手の色で封書が開くようになりました。絵と文章を並べて読み返し、ロゴと達成日入りの記念画像を保存できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49070196874",
  },
  {
    updatedAt: "2026-12-13T12:40:38+09:00",
    summary:
      "プロンプト管理で5つの編集対象を共通設定と参加者に分けました。過去の版と比較すると、違いのある項目を最初に開きます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49061871459",
  },
  {
    updatedAt: "2026-12-13T03:42:06+09:00",
    summary:
      "サービス状態確認にAWSのアイコンを追加し、サービス名の横に異常・注意・未確認の判定を表示しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49010701181",
  },
  {
    updatedAt: "2026-12-13T03:24:18+09:00",
    summary:
      "サービス状態確認でEventBridgeの情報を取得できない不具合を修正しました。CloudFormationはスタックの状態とドリフト未検査の件数を分けて表示します。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49008658142",
  },
  {
    updatedAt: "2026-12-13T02:40:10+09:00",
    summary:
      "サービス状態確認で要確認の理由を先に表示し、複数のサービスの詳細を比較できるようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49004212595",
  },
  {
    updatedAt: "2026-12-13T02:40:10+09:00",
    summary:
      "Android版に「シッテムの箱について」を追加しました。アプリを構成する技術とその用途・採用日、サーバーのAIモデル、月ごとの更新履歴を確認できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/49004212595",
  },
  {
    updatedAt: "2026-12-12T18:49:47+09:00",
    summary:
      "「シッテムの箱について」を刷新しました。モデルや実行環境のバージョンと採用日を並べ、配信記録は新しいタブで開けるようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48959063994",
  },
  {
    updatedAt: "2026-12-12T18:49:47+09:00",
    summary:
      "Android版の「いろいろな記録」を刷新しました。肖像から親愛度を切り替え、ランキングでは首位と次点の勝数の差を確認できます。概算費用もWeb版と同じ3期間に揃えました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48959063994",
  },
  {
    updatedAt: "2026-12-12T12:44:40+09:00",
    summary:
      "概算費用の集計期間を「直近7日」「今月」「全期間」に絞り、合計と内訳を見分けやすくしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48925913649",
  },
  {
    updatedAt: "2026-12-12T10:33:00+09:00",
    summary:
      "「いろいろな記録」のデザインを統一しました。勝利・依頼回数と親愛度の首位を強調し、概算費用は内訳ごとの割合も確認できます。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48912494963",
  },
  {
    updatedAt: "2026-12-12T09:28:01+09:00",
    summary: "勝利・依頼回数ランキングの表に表示される余分なスクロールバーを解消しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48904817218",
  },
  {
    updatedAt: "2026-12-12T05:09:32+09:00",
    summary:
      "「いろいろな記録」をスポーツ紙風に刷新しました。勝利回数の首位と次点の差、依頼者ごとの回数と割合がひと目で分かります。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48863994557",
  },
  {
    updatedAt: "2026-12-12T05:09:32+09:00",
    summary:
      "勝利・依頼回数ランキングの上位を同じ形式で並べ、4位以下の依頼者をその下の一覧にまとめました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48863994557",
  },
  {
    updatedAt: "2026-12-12T02:29:46+09:00",
    summary:
      "コンテナのビルド時に依存パッケージを Socket Firewall Free で検査し、uv の取得元を Docker Hardened Images に揃えました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48834613909",
  },
  {
    updatedAt: "2026-12-11T00:54:50+09:00",
    summary:
      "システム構成を画面の大きさに合わせて表示し、リポジトリ・ソース・ビルドは新しいタブで開くようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48584146222",
  },
  {
    updatedAt: "2026-12-11T00:20:06+09:00",
    summary:
      "「システム構成」で、採用中のモデルや主要バージョン、ソース、ビルド、更新履歴を確認できるようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48576825581",
  },
  {
    updatedAt: "2026-12-10T22:24:50+09:00",
    summary: "ビルドに使う Node.js を 26.15.0、Python を 3.15.3 に更新しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/48553656746",
  },
  {
    updatedAt: "2026-12-08T00:03:47+09:00",
    summary: "モモトークで新しく撮る集合写真を静止画にしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/47847306146",
  },
  {
    updatedAt: "2026-12-03T23:37:40+09:00",
    summary: "討論結果の挿絵は、背景が画面の端まで描かれた画像を掲載するようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/47126654857",
  },
  {
    updatedAt: "2026-12-01T22:58:06+09:00",
    summary: "生徒図鑑を着用者や依頼者で絞ると、条件に合うカードがすべて並ぶようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/46660280949",
  },
  {
    updatedAt: "2026-12-01T21:43:58+09:00",
    summary: "生徒図鑑で、アイコンから着用者を選んでカードを絞り込めるようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/46647495663",
  },
  {
    updatedAt: "2026-11-30T22:12:53+09:00",
    summary:
      "議論の記録に「元の議論へ」「更問を見る」を追加し、議論のつながりをたどりやすくしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/46424366674",
  },
  {
    updatedAt: "2026-11-30T21:26:24+09:00",
    summary:
      "議事録のコードブロックで空白と改行を保ち、長いアスキーアートを横にスクロールできるようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/46417136153",
  },
  {
    updatedAt: "2026-11-30T01:31:21+09:00",
    summary: "討論の結果ページに、勝者が採用案を実行する場面の挿絵を追加しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/46283155726",
  },
  {
    updatedAt: "2026-11-30T00:06:06+09:00",
    summary: "生徒図鑑に、依頼者や複数枚集まった衣装で絞り込む機能を追加しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/46275570338",
  },
  {
    updatedAt: "2026-11-29T23:36:49+09:00",
    summary: "メモリアルロビーで親愛度のリセットが完了すると、ダイアログで知らせるようにしました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/46272910865",
  },
  {
    updatedAt: "2026-11-16T23:11:52+09:00",
    summary: "サーバーで集めたカードを衣装ごとに閲覧できる生徒図鑑を追加しました。",
    sourceUrl: "https://github.com/pitekusu/shittim-chest/actions/runs/43881770399",
  },
];
