// The operator explicitly approved publishing this address for terms, privacy and deletion requests.
export const LEGAL_CONTACT_EMAIL = "pitekusu@gmail.com";

export const DATA_DELETION_SUBJECT = "シッテムの箱 データ削除申請";
export const DATA_DELETION_MAILTO = `mailto:${LEGAL_CONTACT_EMAIL}?subject=${encodeURIComponent(DATA_DELETION_SUBJECT)}&body=${encodeURIComponent(
  "シッテムの箱のデータ削除を申請します。\n\n利用時のDiscordユーザー名（わかる範囲）：\n削除を希望する当サービスのデータ（すべて／特定の投稿・画像など）：\nその他の補足（任意）：\n\n※パスワード、認証コード、アクセストークンは記入しないでください。",
)}`;
