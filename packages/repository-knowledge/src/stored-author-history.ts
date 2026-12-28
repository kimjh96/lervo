import type { AuthorHistory, KeptAuthorHistories } from "./document-author-history.js";
import { commitNamesItsHistory, firstParentChanges } from "./first-parent-changes.js";
import { sha256 } from "./integrity.js";
import type { KeyedPreparationProjection } from "./types.js";

const SCHEMA_VERSION = 1;

interface StoredHeader {
  schemaVersion: typeof SCHEMA_VERSION;
  commit: string;
}

const chunkKey = (chunk: readonly string[]): string => sha256(chunk.join("\0"));

/**
 * The author histories one repository's earlier lint read (ADR-1056). A chunk's history holds for a
 * later commit when no commit since changed one of the chunk's paths; any other chunk is read.
 */
export class StoredAuthorHistory implements KeptAuthorHistories {
  private readonly stored: ReadonlyMap<string, AuthorHistory>;
  private readonly storedCommit: string | null;
  private readonly changes = new Map<string, Promise<ReadonlySet<string> | null>>();
  private commit: string | null = null;
  private used = new Map<string, AuthorHistory>();
  private learned = false;

  private constructor(
    readonly root: string,
    projection: KeyedPreparationProjection | null,
  ) {
    const header = projection?.header as Partial<StoredHeader> | null | undefined;
    const current = header?.schemaVersion === SCHEMA_VERSION && typeof header.commit === "string";
    this.storedCommit = current ? header.commit! : null;
    this.stored = new Map(
      current ? (projection!.entries as readonly [string, AuthorHistory][]) : [],
    );
  }

  /** Null where a commit's name does not decide its history, so nothing may be kept. */
  static async open(
    root: string,
    read: () => Promise<KeyedPreparationProjection | null>,
  ): Promise<StoredAuthorHistory | null> {
    return (await commitNamesItsHistory(root)) ? new StoredAuthorHistory(root, await read()) : null;
  }

  async find(commit: string, chunk: readonly string[]): Promise<AuthorHistory | null> {
    const history = this.stored.get(chunkKey(chunk));
    if (history === undefined || this.storedCommit === null) return null;
    let changes = this.changes.get(commit);
    if (changes === undefined) {
      changes = firstParentChanges(this.root, this.storedCommit, commit);
      this.changes.set(commit, changes);
    }
    const changed = await changes;
    if (changed === null || chunk.some((path) => changed.has(path))) return null;
    this.use(commit, chunk, history);
    return history;
  }

  keep(commit: string, chunk: readonly string[], history: AuthorHistory): void {
    this.use(commit, chunk, history);
    this.learned = true;
  }

  /** The chunks this run asked for at its last commit, or null when the stored ones say the same. */
  snapshot(): KeyedPreparationProjection | null {
    if (this.commit === null) return null;
    if (!this.learned && this.commit === this.storedCommit && this.used.size === this.stored.size)
      return null;
    return {
      header: { schemaVersion: SCHEMA_VERSION, commit: this.commit } satisfies StoredHeader,
      entries: [...this.used],
    };
  }

  private use(commit: string, chunk: readonly string[], history: AuthorHistory): void {
    if (this.commit !== commit) {
      this.commit = commit;
      this.used = new Map();
    }
    this.used.set(chunkKey(chunk), history);
  }
}
