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

  it("breaks only plain opinion paragraphs and keeps quoted sentences together", () => {
    const first = "屋上で見上げた冬の星空を、次の朝にみんなで絵にします。".repeat(3);
    const quote = "先生が「よく見えたね。今度はどの星を探そうか？」と聞きました。";
    const last = "校舎の屋根と星の位置を目印にして、同じ場所でまた観察しましょう。".repeat(3);
    const plain = first + quote + last;
    const link = "[星図](https://example.invalid/chart)";
    const { container } = render(
      <RecordMarkdown opinion className="">
        {[plain, plain + link, "**" + plain + "**"].join("\n\n")}
      </RecordMarkdown>,
    );
    const pieces = Array.from(container.querySelectorAll("p"), (p) => p.textContent);
    expect(pieces).toEqual([first + quote, last, plain + "星図", plain]);
    expect(screen.getByRole("link", { name: "星図" })).toHaveAttribute(
      "href",
      "https://example.invalid/chart",
    );
    expect(container.querySelector("strong")?.textContent).toBe(plain);
  });

  it("gives one complete sentence to the title and retains the entire question and choices", () => {
    const title = "観察会で最初にどの星を紹介しますか？";
    const conditions =
      "遠くまで出かけず学校の屋上から肉眼で見つけられることを条件に、星図の使い方も教えてください。";
    const source = [
      title,
      conditions,
      "",
      "1. **三つ星**",
      "2. シリウス",
      "",
      "# 補足",
      "観察は15分です。",
    ].join("\n");
    render(
      <RecordMarkdown className="" question>
        {source}
      </RecordMarkdown>,
    );
    const primary = screen.getAllByRole("heading", { level: 1 });
    expect(primary).toHaveLength(1);
    expect(primary[0]).toHaveTextContent(title);
    expect(primary[0]).toHaveAttribute("tabIndex", "-1");
    expect(screen.getByText(conditions, { exact: true })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "補足" })).toBeVisible();
    const choices = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(choices[0]!.querySelector("strong")).toHaveTextContent("三つ星");
    expect(choices[1]).toHaveTextContent("シリウス");
  });

  it("does not cut a long sentence, a Markdown link, or a link label into an artificial heading", () => {
    const before = "次の観察会では";
    const after =
      "を使いながら初めて参加する生徒にも分かりやすいように夜空の星を見つける手順を説明してください。";
    render(
      <RecordMarkdown className="" question>
        {before + "[この星図](https://example.invalid/chart)" + after}
      </RecordMarkdown>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "議題" })).toBeVisible();
    const link = screen.getByRole("link", { name: "この星図" });
    expect(link).toHaveAttribute("href", "https://example.invalid/chart");
    expect(link.parentElement).toHaveTextContent(before + "この星図" + after);
  });
  it("keeps an uninterrupted long question after a short generic heading", () => {
    const question =
      "図書室の席で誰もが静かに過ごせるよう窓際に机を並べる配置と大きな机を中央に置く配置のそれぞれについて利点を教えてください。";
    render(
      <RecordMarkdown className="" question>
        {question}
      </RecordMarkdown>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "議題" })).toBeVisible();
    expect(screen.getByText(question)).toBeVisible();
  });
});
