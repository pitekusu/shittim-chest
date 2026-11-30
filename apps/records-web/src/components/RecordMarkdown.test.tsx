import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { RecordMarkdown } from "./RecordMarkdown";

afterEach(cleanup);

describe("RecordMarkdown", () => {
  it("renders raw HTML, image alternatives, and rejected links as text", () => {
    const safeUrl = "https://example.invalid/reference?q=layout#notes";
    const credentialUrl = new URL("https://example.invalid/reference");
    credentialUrl.username = "user";
    const rawHtml = "<strong>HTMLの記述</strong>";
    const source = [
      rawHtml,
      "![元の画像](https://example.invalid/art.png)",
      `[資料](${safeUrl})`,
      "[HTTP](http://example.invalid/reference)",
      "[相対パス](/reference)",
      "[ホスト指定](//example.invalid/reference)",
      `[認証情報](${credentialUrl.href})`,
    ].join("\n\n");
    render(<RecordMarkdown className="">{source}</RecordMarkdown>);

    expect(screen.getByText(rawHtml)).toBeInTheDocument();
    expect(screen.getByText("元の画像")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    for (const label of ["HTTP", "相対パス", "ホスト指定", "認証情報"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }

    expect(screen.getAllByRole("link")).toHaveLength(1);
    const link = screen.getByRole("link", { name: "資料" });
    expect(link).toHaveAttribute("href", safeUrl);
    expect(link).toHaveAttribute("rel", "noreferrer");
  });

  it("renders a Markdown table and indented code in keyboard-scrollable regions", () => {
    const source = [
      "| 記号 | 意味 |",
      "| --- | --- |",
      "| + | 角 |",
      "",
      "    +---+",
      "    | A |",
    ].join("\n");
    render(<RecordMarkdown className="">{source}</RecordMarkdown>);

    const table = screen.getByRole("region", { name: "表" });
    expect(table).toHaveAttribute("tabindex", "0");
    expect(within(table).getByRole("columnheader", { name: "記号" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "角" })).toBeInTheDocument();

    const code = screen.getByRole("region", { name: "コードブロック" });
    expect(code).toHaveAttribute("tabindex", "0");
    expect(code.textContent).toBe("+---+\n| A |\n");
  });
});
