import { posix } from "node:path";

import type { DocumentStalenessGitPort } from "./document-staleness-git.js";
import type { DocumentStalenessFinding, StalenessJudgment } from "./document-staleness-judgment.js";
import type { ChangesSince } from "./first-parent-changes.js";
import { canonicalJson, sha256 } from "./integrity.js";
import type { KeyedPreparationProjection } from "./types.js";

/**
 * What Git says about documents, with what earlier lints judged from it. Whoever keeps the
 * histories gives both, because they stand on the same ground: a commit's name decides its history.
 */
export interface JudgedStalenessGit extends DocumentStalenessGitPort {
  judgments?: KeptStalenessJudgments;
}

/** Changes whenever the shape of a kept judgment does. The build names the code that judged. */
const SCHEMA_VERSION = 3;
const KEY_SEPARATOR = "\0";
const RECORD_SEPARATOR = "\n";
/** Starts the key of the one entry that names the commit; no path is empty. */
const COMMIT_KEY = `${KEY_SEPARATOR}commit${KEY_SEPARATOR}`;
/** Starts the key of an entry that says whether the files a review read still stand (ADR-1197). */
const REVIEW_KEY = `${KEY_SEPARATOR}review${KEY_SEPARATOR}`;

/** Whether the review interval had elapsed when the document was judged. */
type ReviewSide = "due" | "ahead";

/** What decides a judgment beside HEAD and what connects any document. */
interface JudgedBytes {
  path: string;
  textHash: string;
  /** The normalization records that verify the document. */
  records: readonly string[];
}

/** A document with what a commit may have touched of it. */
interface TiedDocument extends JudgedBytes {
  references: readonly { readonly target: string }[];
  /** The paths it may be connected to, asked for only when a reference names a touched path. */
  candidates: () => readonly string[];
}

/** What names a judgment of a document: its bytes, its records, and the side of its review. */
function nameOf({ path, textHash, records }: JudgedBytes, side: ReviewSide): string {
  return [path, textHash, [...records].sort().join(RECORD_SEPARATOR), side].join(KEY_SEPARATOR);
}

/**
 * The key of an entry ends with the hash of its value. A commit can change what is judged of the
 * same bytes, and an entry whose key did not change is not stored again (ADR-0831).
 */
function keyOf(name: string, judgment: StalenessJudgment): string {
  return `${name}${KEY_SEPARATOR}${sha256(canonicalJson(judgment))}`;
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

/** Each path with every folder above it, since a folder is another object once a file in it is. */
function withFoldersAbove(paths: ReadonlySet<string>): ReadonlySet<string> {
  const touched = new Set<string>();
  for (const path of paths)
    for (let at = path; at !== "." && !touched.has(at); at = posix.dirname(at)) touched.add(at);
  return touched;
}

/** What an earlier lint judged, by name, at `commit`. */
interface EarlierJudgments {
  commit: string;
  byName: ReadonlyMap<string, readonly [key: string, value: unknown]>;
  /** By the digest of what a review read, whether that commit held all of it. */
  standings: ReadonlyMap<string, boolean>;
}

/** Null for a projection of another scope, and for one that lost the entry with its commit. */
function earlierJudgments(
  stored: KeyedPreparationProjection | null,
  scope: string,
): EarlierJudgments | null {
  if (stored?.header !== scope) return null;
  let commit: string | null = null;
  const byName = new Map<string, readonly [string, unknown]>();
  const standings = new Map<string, boolean>();
  for (const entry of stored.entries) {
    const [key] = entry;
    if (key.startsWith(COMMIT_KEY)) commit = key.slice(COMMIT_KEY.length);
    else if (key.startsWith(REVIEW_KEY)) {
      const [digest, stands] = key.slice(REVIEW_KEY.length).split(KEY_SEPARATOR);
      standings.set(digest!, stands === String(true));
    } else byName.set(key.slice(0, key.lastIndexOf(KEY_SEPARATOR)), entry);
  }
  return commit === null ? null : { commit, byName, standings };
}

/**
 * What earlier lints judged of each document's staleness, for a lint to judge only the documents
 * that changed since (ADR-1175), or that a commit since touched something of. A judgment is about
 * commits, so whoever hands these over answers for a repository where a commit's name decides its
 * history.
 */
export class KeptStalenessJudgments {
  private readonly judged = new Map<string, StalenessJudgment>();
  private readonly standings = new Map<string, boolean>();
  private scope: string | null = null;
  private head = "";
  private earlier: EarlierJudgments | null = null;
  /** What the commits since the earlier judgments touched. */
  private touched: ReadonlySet<string> = new Set();
  private learned = false;

  constructor(
    private readonly stored: KeyedPreparationProjection | null,
    /** The code that judges, which decides a judgment as much as what it reads does. */
    private readonly build: string,
    private readonly changesSince: ChangesSince,
  ) {}

  /**
   * Starts one evaluation at `head`. What was judged under other `connections`, which name the
   * references that connect a document, or on another line of commits says nothing in this one.
   */
  async under({ head, connections }: { head: string; connections: string }): Promise<void> {
    this.scope = canonicalJson({ schemaVersion: SCHEMA_VERSION, build: this.build, connections });
    this.head = head;
    this.judged.clear();
    this.standings.clear();
    this.learned = false;
    const earlier = earlierJudgments(this.stored, this.scope);
    const changed = earlier === null ? null : await this.changesSince(earlier.commit, head);
    this.earlier = changed === null ? null : earlier;
    this.touched = withFoldersAbove(changed ?? new Set());
  }

  /** What was judged of these bytes, if neither a commit nor the time since has a say in it. */
  known(document: TiedDocument, now: Date): StalenessJudgment | null {
    if (this.earlier === null || this.touches(document)) return null;
    for (const side of ["ahead", "due"] as const) {
      const [key, value] = this.earlier.byName.get(nameOf(document, side)) ?? [];
      if (key === undefined || !keptJudgment(value)) continue;
      if (reviewSide(value.reviewDueAt, now) !== side || this.verifiedByEarlierHead(value))
        continue;
      this.judged.set(key, value);
      return value;
    }
    return null;
  }

  learn(document: JudgedBytes, judgment: StalenessJudgment, now: Date): void {
    const name = nameOf(document, reviewSide(judgment.reviewDueAt, now));
    this.judged.set(keyOf(name, judgment), judgment);
    this.learned = true;
  }

  /**
   * Whether HEAD holds what a review read, by the digest that names it; null when no lint has asked
   * that yet, or a commit since touched one of its `paths`.
   */
  standing(digest: string, paths: readonly string[]): boolean | null {
    const asked = this.standings.get(digest);
    if (asked !== undefined) return asked;
    const stands = this.earlier?.standings.get(digest);
    if (stands === undefined || paths.some((path) => this.touched.has(path))) return null;
    this.standings.set(digest, stands);
    return stands;
  }

  learnStanding(digest: string, stands: boolean): void {
    this.standings.set(digest, stands);
    this.learned = true;
  }

  /** What to store for the next lint; null when that is what was stored, or nothing was judged. */
  snapshot(): KeyedPreparationProjection | null {
    if (this.scope === null) return null;
    if (
      !this.learned &&
      this.earlier?.commit === this.head &&
      this.judged.size === this.earlier.byName.size &&
      this.standings.size === this.earlier.standings.size
    )
      return null;
    // Whether a review stands is in the key, since only an entry with a new key is stored again.
    const standings = [...this.standings].map(([digest, stands]): [string, unknown] => [
      `${REVIEW_KEY}${digest}${KEY_SEPARATOR}${stands}`,
      null,
    ]);
    return {
      header: this.scope,
      entries: [[`${COMMIT_KEY}${this.head}`, null], ...standings, ...this.judged],
    };
  }

  /** Whether a commit since changed what verifies the document, or what it is connected to. */
  private touches({ path, records, references, candidates }: TiedDocument): boolean {
    const { touched } = this;
    if (touched.size === 0) return false;
    if (touched.has(path) || records.some((record) => touched.has(record))) return true;
    return (
      references.some(({ target }) => touched.has(target)) &&
      candidates().some((candidate) => touched.has(candidate))
    );
  }

  /**
   * Whether the commit that was HEAD then is the one that verified a document with a finding. That
   * commit is compared with nothing while it is HEAD, so the finding can be another one after it.
   */
  private verifiedByEarlierHead(judgment: StalenessJudgment): boolean {
    return (
      "finding" in judgment &&
      judgment.finding.verifiedRevision === this.earlier?.commit &&
      this.earlier.commit !== this.head
    );
  }
}
