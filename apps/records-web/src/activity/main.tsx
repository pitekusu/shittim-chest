import { createRoot } from "react-dom/client";
import "../styles/fonts.generated.css";
import "./screen.css";
import { connect, RequestFailure } from "./connection";
import { Notice, Player } from "./Player";

const root = createRoot(document.getElementById("activity")!);
root.render(<Notice message="Discordの参加状態を確認しています" />);

try {
  const party = await connect();
  root.render(<Player party={party} />);
} catch (error) {
  const denied = error instanceof RequestFailure && error.status === 403;
  root.render(
    <Notice
      message={
        denied
          ? "指定サーバーのボイスチャンネルに参加し、Discordから開いてください。"
          : "Discordに接続できませんでした。通信状態をご確認ください。"
      }
      retry={!denied}
    />,
  );
}
