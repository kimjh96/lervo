import { lstat, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import {
  defaultDecisionTaxonomy,
  LervoProjectError,
  loadDecisionTaxonomy,
  loadProjectManifest,
  type DecisionTaxonomy,
} from "@lervo/project";

import { archiveScopes } from "./historical-documents.js";
import { readRelationDocuments } from "./relation-web-documents.js";
import {
  RELATION_WEB_EXTRACTOR_VERSION,
  type RelationLineageRecord,
  type RelationWorkspacePackage,
} from "./relation-web-model.js";
import {
  readRelationDocumentFiles,
  type RelationDocumentFile,
} from "./relation-web-store-files.js";
import {
  readRelationWebBuildBase,
  readRelationWebRevision,
  readRelationWebStore,
  RELATION_WEB_STATE_PATH,
  writeRelationWebStore,
} from "./relation-web-store.js";
import { buildRelationWeb, type RelationWeb, type RelationWebDocuments } from "./relation-web.js";
import { loadDocumentMoveLineages } from "./source-lineage.js";
import { stopPastDeadline, WorkDeadlineExceededError } from "./work-deadline.js";

const execute = promisify(execFile);
const manifestPattern = /^(?:apps|packages)\/[^/]+\/package\.json$/u;

/**
 * The outcome of one relation web refresh (ADR-0562).
 *
 * - `current`: the web was rebuilt from the checkout; `extracted` documents were extracted
 *   again and `reused` kept their extraction. `previous` holds the documents stored before it.
 * - `stale` (`relation_web_stale`): the build or the store write failed. The previous stored web,
 *   if any, stays in place and is returned; `message` carries no document text.
 */
export type RelationWebRefresh =
  | {
      status: "current";
      web: RelationWeb;
      previous: RelationWebDocuments | null;
      extracted: number;
      reused: number;
      durationMs: number;
    }
  | {
      status: "stale";
      code: "relation_web_stale";
      message: string;
      web: RelationWeb | null;
    };

/** Tracked and untracked, not ignored, files; private state is never a relation target. */
export async function repositoryTrackedFiles(root: string): Promise<string[]> {
  const { stdout } = await execute(
    "git",
    [
      "-C",
      root,
      "-c",
      "core.quotePath=false",
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
    ],
    { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 },
  );
  return [
    ...new Set(
      stdout.split("\0").filter((path) => path.length > 0 && !path.startsWith(".lervo/state/")),
    ),
  ];
}

async function headRevision(root: string): Promise<string | null> {
  try {
    const { stdout } = await execute("git", ["-C", root, "rev-parse", "--verify", "HEAD"], {
      timeout: 10_000,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

/**
 * The layout the relation web classifies a checkout's documents with: an uninitialized checkout has
 * no tracked layout yet; an invalid one is a failure.
 */
export async function relationWebTaxonomy(root: string): Promise<DecisionTaxonomy> {
  try {
    return await loadDecisionTaxonomy(root);
  } catch (error) {
    if (error instanceof LervoProjectError && error.code === "not_initialized")
      return defaultDecisionTaxonomy;
    throw error;
  }
}

async function workspacePackages(
  root: string,
  files: readonly string[],
): Promise<RelationWorkspacePackage[]> {
  const packages = await Promise.all(
    files
      .filter((path) => manifestPattern.test(path))
      .map(async (path) => {
        try {
          const name = (
            JSON.parse(await readFile(resolve(root, path), "utf8")) as { name?: unknown }
          ).name;
          return typeof name === "string"
            ? { name, directory: path.slice(0, -"/package.json".length) }
            : null;
        } catch {
          return null;
        }
      }),
  );
  return packages.filter((item): item is RelationWorkspacePackage => item !== null);
}

/**
 * Reviewed document moves, splits, and merges. A deleted or merged move closure retires or
 * redirects the moved path; a split record keeps its source and names one destination.
 */
async function lineage(root: string): Promise<RelationLineageRecord[]> {
  let projectId: string | undefined;
  try {
    projectId = (await loadProjectManifest(root)).projectId;
  } catch {
    return [];
  }
  if (projectId === undefined) return [];
  const { records, structure } = await loadDocumentMoveLineages({
    repositoryRoot: root,
    projectId,
  });
  const moves = records.flatMap(({ file, value }): RelationLineageRecord[] => {
    const moved: RelationLineageRecord = {
      kind: "moved_to",
      from: value.fromPath,
      to: value.toPath,
      record: file,
    };
    if (value.closure?.kind === "document_deleted")
      return [moved, { kind: "retired", from: value.toPath, record: file }];
    if (value.closure?.kind === "document_merged")
      return [
        moved,
        {
          kind: "merged_into",
          from: value.toPath,
          to: value.closure.destinationPath,
          record: file,
        },
      ];
    return [moved];
  });
  return [
    ...moves,
    ...structure.map((item): RelationLineageRecord => ({
      kind: item.kind,
      from: item.sourcePath,
      to: item.destinationPath,
      record: item.file,
    })),
  ];
}

/** The private store path; the state directory is created with mode 0700 and never followed. */
export async function relationWebStorePath(root: string): Promise<string> {
  const directory = resolve(root, ".lervo/state");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Unsafe Lervo state directory.");
  return resolve(root, RELATION_WEB_STATE_PATH);
}

export interface RelationWebBuildResult {
  web: RelationWeb;
  previous: RelationWebDocuments | null;
  extracted: number;
  reused: number;
  /** What this build knows of the documents' files, for `writeRelationWebStore`. */
  files: ReadonlyMap<string, RelationDocumentFile>;
}

/**
 * ADR-0562: builds the relation web of one checkout without writing it. A document whose file was
 * not written since the stored web is not read, and one whose bytes are unchanged keeps its stored
 * extraction. A caller that stores the build gives `now`, a time no later than this call, so the
 * files it read can be known unchanged later. `commands` is the CLI command catalog; `"stored"` keeps
 * the catalog of the stored web, because only the CLI knows its own usage text. Past `deadlineAt`
 * (`performance.now()`), the build stops before its next step with `WorkDeadlineExceededError`.
 */
export async function buildRepositoryRelationWeb(
  root: string,
  input: {
    commands: readonly string[] | "stored";
    now?: Date | undefined;
    deadlineAt?: number | undefined;
  },
): Promise<RelationWebBuildResult> {
  const files = await repositoryTrackedFiles(root);
  stopPastDeadline(input.deadlineAt);
  const [taxonomy, packages, lineageRecords, revision] = await Promise.all([
    relationWebTaxonomy(root),
    workspacePackages(root, files),
    lineage(root),
    headRevision(root),
  ]);
  stopPastDeadline(input.deadlineAt);
  // Reading never creates the state directory, so a read-only caller writes nothing.
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  const previous = readRelationWebBuildBase(store);
  const { documents, stamps } = await readRelationDocuments({
    root,
    files,
    taxonomy,
    stored: {
      documents: previous?.documents ?? new Map(),
      files: previous === null ? new Map() : readRelationDocumentFiles(store),
    },
    beganAt: input.now ?? null,
  });
  stopPastDeadline(input.deadlineAt);
  const build = buildRelationWeb(
    {
      documents,
      trackedFiles: files,
      packages,
      commands: input.commands === "stored" ? (previous?.commands ?? []) : input.commands,
      lineage: lineageRecords,
      archiveScopes: archiveScopes(taxonomy),
      observedRevision: revision,
    },
    previous?.documents,
  );
  const known = new Map(
    [...stamps].map(([path, stamp]): [string, RelationDocumentFile] => [
      path,
      {
        stamp,
        contentHash: build.web.documents.get(path)!.contentHash,
        markedHistorical: build.markedHistorical.has(path),
      },
    ]),
  );
  return {
    web: build.web,
    previous,
    extracted: build.extracted,
    reused: build.reused,
    files: known,
  };
}

/**
 * The relation web that describes HEAD without writing: the stored web when it was built at HEAD
 * under this extractor version, otherwise one built from the checkout.
 */
export async function readCurrentRelationWeb(root: string): Promise<RelationWeb> {
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  const head = await headRevision(root);
  const stored =
    head !== null && readRelationWebRevision(store) === head ? readRelationWebStore(store) : null;
  if (
    stored !== null &&
    // Another process may have stored a web of another revision between the two reads.
    stored.observedRevision === head &&
    [...stored.documents.values()].every(
      (document) => document.extractorVersion === RELATION_WEB_EXTRACTOR_VERSION,
    )
  )
    return stored;
  return (await buildRepositoryRelationWeb(root, { commands: "stored" })).web;
}

/**
 * Rebuilds and stores the web, keeping the stored document lifecycle rows of documents that still
 * exist. `durationMs` covers reading, extraction, and the store write. A refresh that reaches
 * `deadlineAt` before the write writes nothing and throws `WorkDeadlineExceededError`: its caller
 * stopped waiting, so it is neither `current` nor a failed build.
 */
export async function refreshRelationWeb(
  root: string,
  input: {
    commands: readonly string[] | "stored";
    now: Date;
    clock?: () => number;
    deadlineAt?: number | undefined;
  },
): Promise<RelationWebRefresh> {
  let path: string | null = null;
  try {
    const clock = input.clock ?? (() => performance.now());
    const started = clock();
    path = await relationWebStorePath(root);
    const build = await buildRepositoryRelationWeb(root, input);
    stopPastDeadline(input.deadlineAt);
    writeRelationWebStore(path, build.web, input.now.toISOString(), "keep", build.files);
    return {
      status: "current",
      web: build.web,
      previous: build.previous,
      extracted: build.extracted,
      reused: build.reused,
      durationMs: Math.round(clock() - started),
    };
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) throw error;
    return {
      status: "stale",
      code: "relation_web_stale",
      message: error instanceof Error ? error.message : String(error),
      web: path === null ? null : readRelationWebStore(path),
    };
  }
}
