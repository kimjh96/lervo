import type { DocumentStalenessGitPort } from "./document-staleness-git.js";
import type {
  DocumentStalenessFinding,
  StalenessJudgment,
  StalenessJudgmentScope,
} from "./document-staleness-judgment.js";
import { canonicalJson } from "./integrity.js";
import type { KeyedPreparationProjection } from "./types.js";

/**
 * What Git says about documents, with what earlier lints judged from it. Whoever keeps the
 * histories gives both, because they stand on the same ground: a commit's name decides its history.
 */
export interface JudgedStalenessGit extends DocumentStalenessGitPort {
  judgments?: KeptStalenessJudgments;
}

/** Changes whenever the shape of a kept judgment does. The build names the code that judged. */
const SCHEMA_VERSION = 1;
const KEY_SEPARATOR = "\0";

/** Whether the review interval had elapsed when the document was judged. */
type ReviewSide = "due" | "ahead";

/** Under its path, its text's hash, and the side of its review, which with the scope decide it. */
function keyOf(path: string, textHash: string, side: ReviewSide): string {
  return [path, textHash, side].join(KEY_SEPARATOR);
}

/** The side a time is on; a document that nothing is connected to is never due. */
function reviewSide(reviewDueAt: string | null, now: Date): ReviewSide {
  return reviewDueAt !== null && now.getTime() >= Date.parse(reviewDueAt) ? "due" : "ahead";
}

function keptJudgment(value: unknown): value is StalenessJudgment {
  const judgment = value as Partial<StalenessJudgment> | null;
  if (judgment === null || typeof judgment !== "object") return false;
  if (judgment.reviewDueAt !== null && typeof judgment.reviewDueAt !== "string") return false;
  if (judgment.status === "current" || judgment.status === "unevaluated") return true;
  const { finding } = judgment as { finding?: Partial<DocumentStalenessFinding> };
  return (
    (judgment.status === "stale" || judgment.status === "unknown") &&
    typeof finding?.path === "string" &&
    finding.status === judgment.status &&
    Array.isArray(finding.reasons)
  );
}

/**
 * What earlier lints judged of each document's staleness, for a lint to judge only the documents
 * that changed since (ADR-1175). A judgment is about commits, so whoever hands these over answers
 * for a repository where a commit's name decides its history.
 */
export class KeptStalenessJudgments {
  private readonly judged = new Map<string, StalenessJudgment>();
  private scope: string | null = null;
  private earlier: ReadonlyMap<string, unknown> = new Map();
  private learned = false;

  constructor(
    private readonly stored: KeyedPreparationProjection | null,
    /** The code that judges, which decides a judgment as much as what it reads does. */
    private readonly build: string,
  ) {}

  /** Starts one evaluation; what was judged in any other scope says nothing in this one. */
  under(scope: StalenessJudgmentScope): void {
    this.scope = canonicalJson({ schemaVersion: SCHEMA_VERSION, build: this.build, ...scope });
    this.earlier = new Map(this.stored?.header === this.scope ? this.stored.entries : []);
    this.judged.clear();
    this.learned = false;
  }

  /** What was judged of these bytes, if the time since has not made its review due. */
  known(document: { path: string; textHash: string }, now: Date): StalenessJudgment | null {
    for (const side of ["ahead", "due"] as const) {
      const key = keyOf(document.path, document.textHash, side);
      const value = this.earlier.get(key);
      if (!keptJudgment(value) || reviewSide(value.reviewDueAt, now) !== side) continue;
      this.judged.set(key, value);
      return value;
    }
    return null;
  }

  learn(
    document: { path: string; textHash: string },
    judgment: StalenessJudgment,
    now: Date,
  ): void {
    const side = reviewSide(judgment.reviewDueAt, now);
    this.judged.set(keyOf(document.path, document.textHash, side), judgment);
    this.learned = true;
  }

  /** What to store for the next lint; null when that is what was stored, or nothing was judged. */
  snapshot(): KeyedPreparationProjection | null {
    if (this.scope === null) return null;
    if (!this.learned && this.judged.size === this.earlier.size) return null;
    return { header: this.scope, entries: [...this.judged] };
  }
}
