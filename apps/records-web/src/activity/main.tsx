import { createRoot } from "react-dom/client";
import "../styles/fonts.generated.css";
import "./screen.css";
import { connect, denial, directVisit } from "./connection";
import { denialMessages, Notice, Player } from "./Player";

const root = createRoot(document.getElementById("activity")!);
root.render(<Notice message="Discordの参加状態を確認しています" />);

try {
  const connection = await connect();
  root.render(<Player connection={connection} />);
} catch (error) {
  const reason = denial(error);
  const standalone = directVisit();
  root.render(
    <Notice
      message={
        standalone
          ? "指定サーバーのメインチャットで /tv を実行するか、放送案内の「参加」を押してください。"
          : reason
            ? denialMessages[reason]
            : "Discordに接続できませんでした。通信状態をご確認ください。"
      }
      retry={!standalone}
    />,
  );
}
