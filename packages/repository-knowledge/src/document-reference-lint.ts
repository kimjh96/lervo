import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  documentRoleCandidatePaths,
  isConditionalDefaultDocumentRole,
  type DecisionTaxonomy,
} from "@lervo/project";

import type { DocumentReference } from "./document-references.js";
import type { DocumentTextFacts, DocumentTextFactsReader } from "./document-text-facts.js";
import { archiveScopes, inArchiveScope } from "./historical-documents.js";
import { documentPath } from "./document-layout-snapshot.js";
import {
  compileKnowledgeIntakeDisposition,
  knowledgeIntakePolicy,
} from "./knowledge-intake-policy.js";
import type {
  KnowledgeLintIssue,
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

/** Per-code bound; further findings collapse into one truncation finding. */
export const MAXIMUM_REFERENCE_FINDINGS_PER_CODE = 64;
const MAXIMUM_SYMBOL_FILE_BYTES = 1024 * 1024;

export type DocumentReferenceLintCode =
  "document_role_target_missing" | "markdown_link_target_missing" | "entrypoint_reference_missing";

export interface CurrentDocument {
  source: RepositorySource;
  facts: DocumentTextFacts;
}

/**
 * Included Markdown sources describing the current repository, each with what was read from its
 * text. Historical documents are frozen records, so reference and staleness checks skip them
 * (ADR-0464), as they skip a document whose text the scan released.
 */
export function currentMarkdownDocuments(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  taxonomy: DecisionTaxonomy | null,
  factsOf: DocumentTextFactsReader,
): CurrentDocument[] {
  const scopes = archiveScopes(taxonomy);
  return scan.sources
    .flatMap((source) => {
      if (!documentPath.test(source.path) || inArchiveScope(source.path, scopes)) return [];
      const facts = factsOf(source);
      return facts === null || facts.historicalMarker !== null ? [] : [{ source, facts }];
    })
    .sort((left, right) => compare(left.source.path, right.source.path));
}

/** Every directory above these files; one that is there already has its own there too. */
function directoriesAbove(files: ReadonlySet<string>): Set<string> {
  const directories = new Set<string>();
  for (const path of files) {
    let end = path.lastIndexOf("/");
    while (end > 0) {
      const directory = path.slice(0, end);
      if (directories.has(directory)) break;
      directories.add(directory);
      end = directory.lastIndexOf("/");
    }
  }
  return directories;
}

export type RepositoryPathOracle = ReturnType<typeof repositoryPathOracle>;

/** Answers path existence from the scan inventory, confirming misses on the filesystem. */
export function repositoryPathOracle(
  root: string,
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
) {
  const files = new Set(scan.sources.map((source) => source.path));
  const directories = directoriesAbove(files);
  const topLevelNames: ReadonlySet<string> = new Set(
    [...files, ...directories].filter((path) => !path.includes("/")),
  );
  const confirmed = new Map<string, Promise<boolean>>();
  const listed = (path: string) => files.has(path) || directories.has(path);
  return {
    /** Whether the scan holds the path; one it does not hold may still exist. */
    listed,
    /** Each file and directory the scan holds at the root. */
    topLevelNames,
    topLevel: (segment: string) => topLevelNames.has(segment),
    exists(path: string): Promise<boolean> {
      if (listed(path)) return Promise.resolve(true);
      let observation = confirmed.get(path);
      if (observation === undefined) {
        observation = lstat(resolve(root, path)).then(
          () => true,
          () => false,
        );
        confirmed.set(path, observation);
      }
      return observation;
    },
  };
}

/** Whether a reference target is Lervo's own or generated, so a missing one is no finding. */
export function ignoredReferenceTargets(input: {
  policy: RepositoryKnowledgePolicy;
  generatedPaths: ReadonlySet<string>;
}): (target: string) => boolean {
  const publicationRoot = input.policy.publicationRoot.replace(/\/$/u, "");
  const disposition = compileKnowledgeIntakeDisposition(knowledgeIntakePolicy(input.policy));
  return (target) =>
    input.generatedPaths.has(target) ||
    target === publicationRoot ||
    target.startsWith(`${publicationRoot}/`) ||
    disposition(target) === "generated";
}

async function symbolPresent(root: string, path: string, symbol: string): Promise<boolean | null> {
  try {
    const target = resolve(root, path);
    const stats = await lstat(target);
    if (!stats.isFile() || stats.size > MAXIMUM_SYMBOL_FILE_BYTES) return null;
    const name = symbol.split(".").at(-1)!.replace(/[$]/gu, "\\$");
    return new RegExp(`(?<![A-Za-z0-9_$])${name}(?![A-Za-z0-9_$])`, "u").test(
      await readFile(target, "utf8"),
    );
  } catch {
    return null;
  }
}

async function roleIssues(input: {
  taxonomy: DecisionTaxonomy | null;
  exists: (path: string) => Promise<boolean>;
}): Promise<KnowledgeLintIssue[]> {
  const issues: KnowledgeLintIssue[] = [];
  for (const role of input.taxonomy?.documentPolicy.roles ?? []) {
    // Required roles fail through document_role_conflict; Lervo-owned roles appear lazily.
    if (role.required || role.lifecycleOwner === "lervo") continue;
    const candidates = documentRoleCandidatePaths(role);
    if ((await Promise.all(candidates.map((path) => input.exists(path)))).includes(true)) continue;
    if (isConditionalDefaultDocumentRole(role)) continue;
    issues.push({
      code: "document_role_target_missing",
      severity: "warning",
      path: role.path,
      target: role.path,
      message: `The optional document role ${role.roleId} has no file at ${role.path} or its legacy aliases.`,
    });
  }
  return issues;
}

async function entrypointIssues(input: {
  root: string;
  source: RepositorySource;
  references: readonly DocumentReference[];
  oracle: RepositoryPathOracle;
  ignored: (target: string) => boolean;
}): Promise<KnowledgeLintIssue[]> {
  const issues: KnowledgeLintIssue[] = [];
  for (const reference of input.references) {
    if (reference.target === input.source.path || input.ignored(reference.target)) continue;
    if (reference.weak && !input.oracle.topLevel(reference.target.split("/")[0]!)) continue;
    const present = await input.oracle.exists(reference.target);
    if (!present) {
      issues.push({
        code: "entrypoint_reference_missing",
        severity: "warning",
        path: input.source.path,
        target: reference.target,
        reasons: ["path_missing"],
        message: `Line ${reference.line} references ${reference.target}, which does not exist.`,
      });
      continue;
    }
    if (reference.kind !== "code_symbol") continue;
    if ((await symbolPresent(input.root, reference.target, reference.symbol!)) !== false) continue;
    issues.push({
      code: "entrypoint_reference_missing",
      severity: "warning",
      path: input.source.path,
      target: reference.target,
      reasons: ["symbol_missing"],
      message: `Line ${reference.line} references symbol ${reference.symbol} in ${reference.target}, which no longer contains it.`,
    });
  }
  return issues;
}

async function markdownLinkIssues(input: {
  source: RepositorySource;
  references: readonly DocumentReference[];
  oracle: RepositoryPathOracle;
  ignored: (target: string) => boolean;
}): Promise<KnowledgeLintIssue[]> {
  const issues: KnowledgeLintIssue[] = [];
  for (const reference of input.references) {
    // Most links have a listed target, and whether a target is ignored costs far more to tell.
    if (reference.kind !== "markdown_link" || input.oracle.listed(reference.target)) continue;
    if (input.ignored(reference.target) || (await input.oracle.exists(reference.target))) continue;
    issues.push({
      code: "markdown_link_target_missing",
      severity: "warning",
      path: input.source.path,
      target: reference.target,
      message: `Line ${reference.line} links to ${reference.target}, which does not exist.`,
    });
  }
  return issues;
}

function bounded(issues: KnowledgeLintIssue[]): KnowledgeLintIssue[] {
  const byCode = new Map<string, KnowledgeLintIssue[]>();
  for (const issue of issues) {
    const values = byCode.get(issue.code) ?? [];
    values.push(issue);
    byCode.set(issue.code, values);
  }
  const result: KnowledgeLintIssue[] = [];
  for (const code of [...byCode.keys()].sort()) {
    const values = byCode.get(code)!;
    result.push(...values.slice(0, MAXIMUM_REFERENCE_FINDINGS_PER_CODE));
    if (values.length > MAXIMUM_REFERENCE_FINDINGS_PER_CODE)
      result.push({
        code: "document_reference_findings_truncated",
        severity: "warning",
        path: ".",
        reasons: [code],
        message: `${values.length - MAXIMUM_REFERENCE_FINDINGS_PER_CODE} additional ${code} findings were omitted from this bounded report.`,
      });
  }
  return result;
}

/**
 * Reports missing optional role targets, broken relative Markdown links, and entrypoint
 * references to missing repository paths or symbols. It reads only; findings are warnings.
 */
export async function lintDocumentReferences(input: {
  root: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  policy: RepositoryKnowledgePolicy;
  generatedPaths: ReadonlySet<string>;
  taxonomy: DecisionTaxonomy | null;
  documents: readonly CurrentDocument[];
  oracle: RepositoryPathOracle;
}): Promise<KnowledgeLintIssue[]> {
  const { oracle } = input;
  const ignored = ignoredReferenceTargets(input);
  // The filesystem, not the scan, answers role targets: generated entrypoints are not scanned.
  const issues: KnowledgeLintIssue[] = await roleIssues({
    taxonomy: input.taxonomy,
    exists: (path) => oracle.exists(path),
  });
  for (const { source, facts } of input.documents) {
    const { proseReferences } = facts;
    issues.push(
      ...(proseReferences === null
        ? await markdownLinkIssues({ source, references: facts.references, oracle, ignored })
        : await entrypointIssues({
            root: input.root,
            source,
            references: proseReferences,
            oracle,
            ignored,
          })),
    );
  }
  return bounded(
    issues.sort(
      (left, right) =>
        compare(left.code, right.code) ||
        compare(left.path, right.path) ||
        compare(left.target ?? "", right.target ?? "") ||
        compare(left.message, right.message),
    ),
  );
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
