import type { Plugin } from "vite-plus";

export interface GuardChunk {
  readonly facadeModuleId: string | null;
  readonly fileName: string;
  readonly imports: string[];
  readonly isEntry: boolean;
  readonly moduleIds: string[];
  readonly css?: readonly string[];
}

export const HTML_ENTRY_FILES = [
  "terms/index.html",
  "privacy-policy/index.html",
  "data-deletion/index.html",
  "design-system/index.html",
  "index.html",
] as const;

function htmlEntryFile(chunk: GuardChunk): string | undefined {
  if (!chunk.isEntry) return undefined;
  const facade = normalizeModuleId(chunk.facadeModuleId ?? "");
  return HTML_ENTRY_FILES.find((file) => facade.endsWith(`/${file}`));
}

const ROUTES = {
  DesignSystemPage: {
    facade: "/src/routes/DesignSystemPage.tsx",
    ownedModules: ["/src/design/chapters.ts", "/src/design/history.ts"],
  },
  GalleryPage: {
    facade: "/src/routes/GalleryPage.tsx",
    ownedModules: [
      "/src/generated/gallery-collection-list-response-validator.mjs",
      "/src/generated/gallery-roster-response-validator.mjs",
      "/src/generated/gallery-detail-response-validator.mjs",
      "/src/generated/gallery-thumbnails-response-validator.mjs",
      "/src/generated/gallery-original-response-validator.mjs",
    ],
  },
  AronaPage: {
    facade: "/src/routes/AronaPage.tsx",
    ownedModules: ["/src/arona/viewer.js", "/src/arona/rig/stage.js"],
  },
  MomotalkPage: {
    facade: "/src/routes/MomotalkPage.tsx",
    ownedModules: [
      "/src/generated/momotalk-weeks-response-validator.mjs",
      "/src/generated/momotalk-rooms-response-validator.mjs",
      "/src/generated/momotalk-room-v4-response-validator.mjs",
    ],
  },
  RecordsHome: {
    facade: "/src/routes/RecordsHome.tsx",
    ownedModules: [
      "/src/generated/record-list-response-validator.mjs",
      "/src/generated/record-requesters-response-validator.mjs",
    ],
  },
  RecordDetail: {
    facade: "/src/routes/RecordDetail.tsx",
    ownedModules: [
      "/src/generated/record-detail-response-validator.mjs",
      "/src/components/VoteEnvelopes.tsx",
    ],
  },
  RankingsPage: {
    facade: "/src/routes/RankingsPage.tsx",
    ownedModules: [
      "/src/generated/rankings-response-validator.mjs",
      "/src/generated/costs-response-validator.mjs",
    ],
  },
  AdminPage: {
    facade: "/src/routes/AdminPage.tsx",
    ownedModules: [],
  },
  AdminPromptsPage: {
    facade: "/src/routes/AdminPromptsPage.tsx",
    ownedModules: [
      "/src/generated/admin-prompts-response-validator.mjs",
      "/src/generated/admin-apply-response-validator.mjs",
      "/src/generated/admin-revisions-response-validator.mjs",
      "/src/generated/admin-revision-response-validator.mjs",
    ],
  },
  MemorialPage: {
    facade: "/src/routes/MemorialPage.tsx",
    ownedModules: [
      "/src/generated/memorial-state-response-validator.mjs",
      "/src/generated/memorial-upload-response-validator.mjs",
      "/src/generated/memorial-memory-response-validator.mjs",
    ],
  },
} as const;

const INITIAL_MODULES = [
  "/src/generated/session-response-validator.mjs",
  "/src/generated/error-response-validator.mjs",
] as const;

function normalizeModuleId(moduleId: string): string {
  return moduleId.replaceAll("\\", "/").split("?", 1)[0] ?? moduleId;
}

function findUniqueChunk(
  chunks: readonly GuardChunk[],
  predicate: (chunk: GuardChunk) => boolean,
  label: string,
): GuardChunk {
  const matches = chunks.filter(predicate);
  if (matches.length !== 1 || matches[0] === undefined) {
    throw new Error(`code_splitting_module_graph_${label}: expected=1 actual=${matches.length}`);
  }
  return matches[0];
}

export function staticClosure(
  root: GuardChunk,
  chunksByFileName: ReadonlyMap<string, GuardChunk>,
): Set<string> {
  const closure = new Set<string>();
  const pending = [root.fileName];
  while (pending.length > 0) {
    const fileName = pending.pop();
    if (fileName === undefined || closure.has(fileName)) continue;
    closure.add(fileName);
    const chunk = chunksByFileName.get(fileName);
    if (chunk !== undefined) pending.push(...chunk.imports);
  }
  return closure;
}

export function assertCodeSplittingModuleOwnership(chunks: readonly GuardChunk[]): void {
  const chunksByFileName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const entries = HTML_ENTRY_FILES.map((file) =>
    findUniqueChunk(chunks, (chunk) => htmlEntryFile(chunk) === file, `${file}_entry_count`),
  );
  if (chunks.filter((chunk) => chunk.isEntry).length !== entries.length) {
    throw new Error("code_splitting_module_graph_unexpected_entry");
  }
  const initialClosures = entries.map((entry) => staticClosure(entry, chunksByFileName));
  const initialClosure = new Set(initialClosures.values().flatMap((closure) => closure));
  const routeClosures = new Map<string, Set<string>>();

  for (const [routeName, route] of Object.entries(ROUTES)) {
    const routeChunk = findUniqueChunk(
      chunks,
      (chunk) => normalizeModuleId(chunk.facadeModuleId ?? "").endsWith(route.facade),
      `${routeName}_chunk_count`,
    );
    routeClosures.set(routeName, staticClosure(routeChunk, chunksByFileName));
  }

  const ownerOf = (moduleSuffix: string): GuardChunk =>
    findUniqueChunk(
      chunks,
      (chunk) => chunk.moduleIds.some((moduleId) => moduleId.endsWith(moduleSuffix)),
      `${moduleSuffix.replaceAll("/", "_")}_owner_count`,
    );

  function assertOwners(moduleSuffix: string, allowedRoutes: readonly string[]): void {
    const owner = ownerOf(moduleSuffix);
    if (
      initialClosure.has(owner.fileName) ||
      allowedRoutes.some((route) => !routeClosures.get(route)?.has(owner.fileName))
    ) {
      throw new Error(`code_splitting_module_graph_wrong_owner: ${moduleSuffix}`);
    }
    for (const [otherRouteName, otherClosure] of routeClosures) {
      if (!allowedRoutes.includes(otherRouteName) && otherClosure.has(owner.fileName)) {
        throw new Error(`code_splitting_module_graph_shared_route_module: ${moduleSuffix}`);
      }
    }
  }

  for (const [routeName, route] of Object.entries(ROUTES)) {
    for (const moduleSuffix of route.ownedModules) assertOwners(moduleSuffix, [routeName]);
  }
  // Prompt publication checks service status. This read-only API is the only
  // validator deliberately shared between the two independent admin routes.
  assertOwners("/src/generated/admin-status-response-validator.mjs", [
    "AdminPage",
    "AdminPromptsPage",
  ]);

  for (const moduleSuffix of INITIAL_MODULES) {
    const owner = ownerOf(moduleSuffix);
    if (initialClosures.some((closure) => !closure.has(owner.fileName))) {
      throw new Error(`code_splitting_module_graph_initial_module_deferred: ${moduleSuffix}`);
    }
  }
}

export function codeSplittingModuleOwnershipGuard(): Plugin {
  return {
    name: "records-code-splitting-module-ownership",
    apply: "build",
    generateBundle(_options, bundle) {
      const chunks: GuardChunk[] = Object.values(bundle)
        .filter((output) => output.type === "chunk")
        .map((chunk) => ({
          facadeModuleId: chunk.facadeModuleId,
          fileName: chunk.fileName,
          imports: chunk.imports,
          isEntry: chunk.isEntry,
          moduleIds: Object.keys(chunk.modules).map(normalizeModuleId),
        }));
      assertCodeSplittingModuleOwnership(chunks);
      // Emit only public asset names, never build-machine paths or source text.
      // The post-build byte gate follows this exact Rollup static import graph.
      this.emitFile({
        type: "asset",
        fileName: "records-code-splitting.json",
        source: JSON.stringify({
          schemaVersion: 1,
          chunks: chunks.map((chunk) => {
            const output = bundle[chunk.fileName];
            const metadata =
              output !== undefined && "viteMetadata" in output
                ? (output.viteMetadata as { importedCss?: Set<string> })
                : undefined;
            return {
              fileName: chunk.fileName,
              imports: chunk.imports,
              css: [...(metadata?.importedCss ?? [])],
              isEntry: chunk.isEntry,
              html: htmlEntryFile(chunk) ?? null,
              route:
                Object.entries(ROUTES).find(([, route]) =>
                  normalizeModuleId(chunk.facadeModuleId ?? "").endsWith(route.facade),
                )?.[0] ?? null,
            };
          }),
        }),
      });
    },
  };
}
