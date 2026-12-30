import { readFile, writeFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { createServer } from "vite";

// 審査やスクリプト無効の閲覧でも、アプリと同じ本文・リンク・連絡先を返す。
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { PublicDocument, PublicNavigation } = await server.ssrLoadModule(
    "/src/components/PublicDocument.tsx",
  );
  const { pages } = await server.ssrLoadModule("/src/data/legalDocuments.tsx");
  for (const [page, { path }] of Object.entries(pages)) {
    const file = new URL(`../dist${path}/index.html`, import.meta.url);
    const html = await readFile(file, "utf8");
    const body = renderToStaticMarkup(
      createElement(
        StaticRouter,
        { location: path },
        createElement(PublicNavigation, { page }),
        createElement(PublicDocument, { page }),
      ),
    );
    await writeFile(
      file,
      html.replace("</body>", () => `<noscript class="public-document">${body}</noscript></body>`),
    );
  }
} finally {
  await server.close();
}
