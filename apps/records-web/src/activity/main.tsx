import { createRoot } from "react-dom/client";
import "../styles/fonts.generated.css";
import "./screen.css";
import { connect, denial, directVisit } from "./connection";
import { denialMessages, Notice, Player } from "./Player";

const root = createRoot(document.getElementById("activity")!);
root.render(<Notice message="Discordの参加状態を確認しています" />);

try {
  const party = await connect();
  root.render(<Player party={party} />);
} catch (error) {
  const reason = denial(error);
  const standalone = directVisit();
  root.render(
    <Notice
      message={
        standalone
          ? "指定サーバーの通話に入り、メインチャットで /tv の招待にある「参加」を押してください。"
          : reason
            ? denialMessages[reason]
            : "Discordに接続できませんでした。通信状態をご確認ください。"
      }
      retry={!standalone}
    />,
  );
}
