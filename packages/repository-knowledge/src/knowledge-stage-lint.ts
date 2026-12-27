import { CONCEPT_PUBLICATION_MISSING } from "./concept-publication-lint.js";
import { requireCompleteRepositoryKnowledgeCoverage } from "./scan-completeness.js";
import {
  RepositoryKnowledgeError,
  type KnowledgeLintIssue,
  type KnowledgeLintResult,
} from "./types.js";

export const structuralKnowledgeLintCodes = new Set([
  "generated_output_modified",
  "generated_output_outside_repository",
  "invalid_concept",
  "invalid_generation_manifest",
  "publication_language_mismatch",
  CONCEPT_PUBLICATION_MISSING,
  "publication_outside_repository",
  "publication_path_conflict",
  "publication_size_exceeded",
]);

export const normalizationKnowledgeLintCodes = new Set([
  "document_rewrite_ownership_conflict",
  "invalid_document_normalization_record",
]);

export const instructionBridgeKnowledgeLintCodes = new Set([
  ...structuralKnowledgeLintCodes,
  "instruction_bridge_binding_stale",
  "instruction_bridge_target_invalid",
  "invalid_instruction_bridge_record",
]);

export const repositoryLayoutKnowledgeLintCodes = new Set([
  ...instructionBridgeKnowledgeLintCodes,
  ...normalizationKnowledgeLintCodes,
  "ungrouped_decision_document",
]);

function issueCoordinate(issue: KnowledgeLintIssue): string {
  return `${issue.code}:${issue.path}`;
}

function linkCoordinate(issue: KnowledgeLintIssue): string {
  return `${issue.path}\0${issue.target ?? ""}`;
}

function linksTruncated(result: KnowledgeLintResult): boolean {
  return result.issues.some(
    (issue) =>
      issue.code === "document_reference_findings_truncated" &&
      issue.reasons?.includes("markdown_link_target_missing") === true,
  );
}

/** Links broken after a content rewrite in a written document that were not broken before it. */
function newlyBrokenLinks(input: {
  before: KnowledgeLintResult;
  after: KnowledgeLintResult;
  rejectNewBrokenLinksIn?: ReadonlySet<string>;
}): KnowledgeLintIssue[] {
  const written = input.rejectNewBrokenLinksIn;
  if (written === undefined || written.size === 0) return [];
  if (linksTruncated(input.before) || linksTruncated(input.after)) return [];
  const before = new Set(
    input.before.issues
      .filter((issue) => issue.code === "markdown_link_target_missing")
      .map((issue) => linkCoordinate(issue)),
  );
  return input.after.issues.filter(
    (issue) =>
      issue.code === "markdown_link_target_missing" &&
      written.has(issue.path) &&
      !before.has(linkCoordinate(issue)),
  );
}

/**
 * Publications an operation removed while their concepts still name them. Between generations lint
 * only warns about a deleted document, because its author may delete it at any time; an operation
 * that removed one without its concept lost it. `isOwnLoss` tells the operation's own paths.
 */
export function lostPublications(
  after: KnowledgeLintResult,
  isOwnLoss: (issue: KnowledgeLintIssue) => boolean,
): KnowledgeLintIssue[] {
  return after.issues.filter(
    (issue) => issue.code === CONCEPT_PUBLICATION_MISSING && isOwnLoss(issue),
  );
}

/** The most findings a failed stage names. */
const MAXIMUM_NAMED_FINDINGS = 20;

/** A stage's bytes were rolled back because of these findings, each with the file it is about. */
export class KnowledgeStageLintError extends RepositoryKnowledgeError {
  readonly findings: ReadonlyArray<{ code: string; path: string }>;

  constructor(message: string, issues: readonly KnowledgeLintIssue[]) {
    super("knowledge_lint_failed", message);
    this.findings = issues
      .slice(0, MAXIMUM_NAMED_FINDINGS)
      .map(({ code, path }) => ({ code, path }));
  }
}

/**
 * A content rewrite broke links it did not break before. The stage's bytes are rolled back like any
 * other blocking finding; the caller settles the rewrite as rejected instead of retrying it.
 */
export class KnowledgeStageBrokenLinkError extends KnowledgeStageLintError {
  readonly links: ReadonlyArray<{ path: string; target: string }>;

  constructor(stage: string, issues: readonly KnowledgeLintIssue[]) {
    const links = issues.map((issue) => ({ path: issue.path, target: issue.target ?? "" }));
    super(
      `Deterministic lint failed after ${stage}. Materialized bytes were rejected and rolled back. The rewrite broke ${links.length} Markdown link(s): ${links
        .slice(0, MAXIMUM_NAMED_FINDINGS)
        .map((link) => `${link.path} -> ${link.target}`)
        .join(", ")}`,
      issues,
    );
    this.links = links;
  }
}

/** The failure of a stage whose bytes these findings block; the message names each of them. */
export function knowledgeStageRejected(
  stage: string,
  blocking: readonly KnowledgeLintIssue[],
): KnowledgeStageLintError {
  const summary = blocking
    .slice(0, MAXIMUM_NAMED_FINDINGS)
    .map((issue) => issueCoordinate(issue))
    .join(", ");
  return new KnowledgeStageLintError(
    `Deterministic lint failed after ${stage}. Materialized bytes were rejected and rolled back. Blocking findings observed before rollback: ${summary}`,
    blocking,
  );
}

export function validateKnowledgeStage(input: {
  stage: string;
  before: KnowledgeLintResult;
  after: KnowledgeLintResult;
  ownedErrorCodes: ReadonlySet<string>;
  /**
   * The paths the stage wrote. An owned error that was there before and is about another path does
   * not block: the stage did not make it, and a later stage repairs it. Without it, every owned
   * error blocks.
   */
  writtenPaths?: ReadonlySet<string>;
  expectedTransitionCodes?: ReadonlySet<string>;
  /**
   * Documents a content-rewriting stage wrote in place. A Markdown link it newly broke in one of
   * them is rejected with `KnowledgeStageBrokenLinkError`. Broken links are warnings, so the error
   * rule alone let a background normalization commit two of them (core-loop host defect 4). A
   * stage that moves documents passes nothing, because a moved document's existing broken link
   * reappears under its new path. A truncated link report on either side disables the check, since
   * a link cut from the earlier report would otherwise look new.
   */
  rejectNewBrokenLinksIn?: ReadonlySet<string>;
}): KnowledgeLintResult {
  requireCompleteRepositoryKnowledgeCoverage(input.before);
  requireCompleteRepositoryKnowledgeCoverage(input.after);
  const beforeErrors = new Set(
    input.before.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => issueCoordinate(issue)),
  );
  const beforeFindings = new Set(input.before.issues.map((issue) => issueCoordinate(issue)));
  const lost = new Set(
    lostPublications(input.after, (issue) => !beforeFindings.has(issueCoordinate(issue))),
  );
  const expectedTransitions = input.expectedTransitionCodes ?? new Set<string>();
  const blocking = input.after.issues.filter(
    (issue) =>
      (issue.severity === "error" || lost.has(issue)) &&
      !expectedTransitions.has(issue.code) &&
      (!beforeErrors.has(issueCoordinate(issue)) ||
        (input.ownedErrorCodes.has(issue.code) && input.writtenPaths?.has(issue.path) !== false)),
  );
  const brokenLinks = newlyBrokenLinks(input);
  if (blocking.length === 0 && brokenLinks.length > 0)
    throw new KnowledgeStageBrokenLinkError(input.stage, brokenLinks);
  if (blocking.length > 0) throw knowledgeStageRejected(input.stage, blocking);
  const issues = input.after.issues.map((issue) => {
    if (issue.severity !== "error") return issue;
    const expected = expectedTransitions.has(issue.code);
    if (!expected && !beforeErrors.has(issueCoordinate(issue))) return issue;
    return {
      ...issue,
      severity: "warning" as const,
      message: `${issue.message} ${
        expected
          ? "Expected until the next ordered lifecycle stage."
          : "This pre-existing issue is retained for a later lifecycle stage."
      }`,
    };
  });
  return { ...input.after, valid: true, issues };
}
