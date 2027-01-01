import { inOneOrder } from "@lervo/name-order-contract";

import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  INSTRUCTION_DIRECTORY,
} from "./generated-durable-instructions.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { INSTRUCTION_ENTRYPOINT_PATH } from "./recorded-entrypoints.js";
import type {
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
} from "./types.js";

/** The bounded canonical-instruction catalog that durable-instruction grounding and capture see. */
export interface DurableInstructionCatalogInspection {
  complete: boolean;
  sourceSnapshotId: string;
  semanticCatalog: {
    schemaVersion: 1;
    retrievalLanguage: string;
    canonicalInstructions: {
      complete: boolean;
      entries: Array<{ path: string; contentHash: string; excerpt: string }>;
    };
  };
  /**
   * ADR-0702: each source's whole text by path, kept outside the request, so a replaced or later
   * rule is checked against all of it even when the request names it by title.
   */
  fullTexts?: ReadonlyMap<string, string>;
}

/** ADR-0702: every source is named, up to this many; past it the catalog is incomplete. */
export const MAXIMUM_CATALOG_ENTRIES = 256;
/**
 * ADR-1068: sources carry their whole text, newest rules first, while the texts fit; the rest their
 * title. No text is cut, since a reader cannot tell what a cut text leaves out.
 */
export const MAXIMUM_CATALOG_TEXT_BYTES = 256 * 1024;

/** Whether a catalog names the file at this path, and so reads its text from the scan. */
export function isInstructionCatalogPath(path: string): boolean {
  return path === INSTRUCTION_ENTRYPOINT_PATH || path.startsWith(`${INSTRUCTION_DIRECTORY}/`);
}

/** The rule or instruction file a catalog names. */
export interface DurableInstructionCatalogSource {
  path: string;
  content: string;
  /** The store version a rule's text became current in; newer rules keep their text. */
  version?: number;
  /** What delivery adds under the text: the sentences a later rule replaced, or that ended. */
  partsNote?: string;
}

/** A source's title line, its first heading or else its first line, for a catalog over budget. */
function titleLine(content: string): string {
  const body = content.replace(/^---\n[\s\S]*?\n---\n/u, "");
  const heading = /^#{1,6} .+$/mu.exec(body)?.[0];
  const line = heading ?? body.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  return [...line.trim()].slice(0, 200).join("");
}

/**
 * Projects `AGENTS.md` and `docs/instructions/**` from one scan. The catalog is complete only
 * when every instruction source is named within the bound; an incomplete catalog never yields a
 * candidate. A source past the text budget is named by its title line (ADR-0702).
 * `ownerRules`, once the knowledge store holds them, are the owner rules in force by their former
 * paths: they stand in for the generated rule folder, whose files no reader uses any more.
 */
export function inspectDurableInstructionCatalog(input: {
  policy: RepositoryKnowledgePolicy;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  ownerRules?: readonly DurableInstructionCatalogSource[];
}): DurableInstructionCatalogInspection {
  const generated = `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`;
  const sources: DurableInstructionCatalogSource[] = [
    ...input.scan.sources.filter(
      (source): source is typeof source & { content: string } =>
        source.status === "included" &&
        source.content !== undefined &&
        isInstructionCatalogPath(source.path) &&
        (input.ownerRules === undefined || !source.path.startsWith(generated)),
    ),
    ...(input.ownerRules ?? []),
  ].sort((left, right) => inOneOrder(left.path, right.path));
  const complete = sources.length <= MAXIMUM_CATALOG_ENTRIES;
  const named = sources.slice(0, MAXIMUM_CATALOG_ENTRIES).map((source) => ({
    path: source.path,
    contentHash: sha256(source.content),
    excerpt: `${source.content}${source.partsNote ?? ""}`,
  }));
  const fullTexts = new Map(named.map((entry) => [entry.path, entry.excerpt]));
  // Texts go first to the repository's own instructions, then to the newest rules: a rule named
  // only by its title is the one a new statement is likeliest to repeat, so it should be old.
  const versions = new Map((input.ownerRules ?? []).map((rule) => [rule.path, rule.version]));
  const priority = [...named].sort((left, right) => {
    const a = versions.get(left.path);
    const b = versions.get(right.path);
    if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? -1 : 1;
    return b - a || inOneOrder(left.path, right.path);
  });
  const quoted = new Set<string>();
  let used = 0;
  for (const entry of priority) {
    used += Buffer.byteLength(entry.excerpt, "utf8");
    if (used <= MAXIMUM_CATALOG_TEXT_BYTES) quoted.add(entry.path);
  }
  const entries = named.map((entry) => {
    if (quoted.has(entry.path)) return entry;
    const source = sources.find((candidate) => candidate.path === entry.path)!;
    return { ...entry, excerpt: titleLine(source.content) };
  });
  return {
    complete,
    sourceSnapshotId: input.scan.snapshotId,
    semanticCatalog: {
      schemaVersion: 1,
      retrievalLanguage: input.policy.publication.language,
      canonicalInstructions: { complete, entries },
    },
    fullTexts,
  };
}

/** Each named source with its text, for the texts of replaced and later rules (ADR-0702). */
export function catalogRuleTexts(
  catalog: DurableInstructionCatalogInspection,
): Array<{ path: string; excerpt: string }> {
  return catalog.semanticCatalog.canonicalInstructions.entries.map((entry) => ({
    path: entry.path,
    excerpt: catalog.fullTexts?.get(entry.path) ?? entry.excerpt,
  }));
}

/**
 * Digest of the instruction entries alone. Unlike the source snapshot, it does not change when
 * unrelated repository files or execution events change, so review can bind to it.
 */
export function durableInstructionCatalogDigest(
  entries: ReadonlyArray<{ path: string; contentHash: string }>,
): string {
  return sha256(
    canonicalJson({
      entries: entries
        .map((entry) => ({ path: entry.path, contentHash: entry.contentHash }))
        .sort((left, right) => inOneOrder(left.path, right.path)),
    }),
  );
}
