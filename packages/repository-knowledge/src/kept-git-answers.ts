import { posix } from "node:path";
import { serialize } from "node:v8";

import { withFoldersAbove, type ChangesSince } from "./first-parent-changes.js";
import { canonicalJson, sha256 } from "./integrity.js";
import type { KeyedPreparationProjection } from "./types.js";

/** Changes whenever what is asked under one name, or the shape of an answer, does. */
const SCHEMA_VERSION = 1;
const KEY_SEPARATOR = "\0";
/** Starts the key of the one entry that names the commit the answers were given at. */
const COMMIT_KEY = `${KEY_SEPARATOR}commit${KEY_SEPARATOR}`;
/** Starts the key of the one entry that counts the checks that gave way since one was whole. */
const GIVEN_WAY_KEY = `${KEY_SEPARATOR}given-way${KEY_SEPARATOR}`;
/** Says how Git reads other files, so a commit that touches one can change any answer. */
const ATTRIBUTES_FILE = ".gitattributes";

/** One question to Git: what it asks, and the paths whose commits can change the answer. */
export interface GitQuestion {
  asks: readonly unknown[];
  paths: readonly string[];
}

/** Answers a question from what was kept, or asks Git with `read`, whose failure is not kept. */
export type AskGit = <T>(question: GitQuestion, read: () => Promise<T>) => Promise<T>;

/** Asks Git each time, where nothing may be kept. */
export const askGitEachTime: AskGit = (_question, read) => read();

interface KeptAnswer {
  paths: readonly string[];
  value: unknown;
}

/** How a check ended: it asked everything, gave way between two questions, or failed. */
export type CheckEnd = "whole" | "gave_way" | "failed";

const nameOf = ({ asks }: GitQuestion): string => sha256(canonicalJson(asks));

/**
 * The key of an entry ends with the hash of what it holds: an entry whose key did not change is
 * not stored again (ADR-0831).
 */
const keyOf = (name: string, answer: KeptAnswer): string =>
  `${name}${KEY_SEPARATOR}${sha256(serialize(answer))}`;

/**
 * What Git answered an earlier check's questions, for a check at `head` to ask only what it was
 * never asked and what a commit since touched (ADR-1206). Whoever hands these over answers for a
 * repository where a commit's name decides its history.
 */
export class KeptGitAnswers {
  private readonly answers = new Map<string, KeptAnswer>();
  /** How many questions earlier checks had an answer to, whether that answer still holds. */
  private readonly storedCount: number;
  private readonly carried: ReadonlyMap<string, KeptAnswer>;
  private asked = 0;

  private constructor(
    private readonly head: string,
    stored: ReadonlyMap<string, KeptAnswer>,
    private readonly storedAt: string | null,
    /** How many checks in a row gave way before this one. */
    readonly gaveWayInRow: number,
    touched: ReadonlySet<string> | null,
  ) {
    this.storedCount = stored.size;
    const holds = touched === null ? () => false : untouchedBy(touched);
    this.carried = new Map([...stored].filter(([, { paths }]) => holds(paths)));
  }

  static async at(
    head: string,
    projection: KeyedPreparationProjection | null,
    changesSince: ChangesSince,
  ): Promise<KeptGitAnswers> {
    const stored = new Map<string, KeptAnswer>();
    let commit: string | null = null;
    let gaveWay = 0;
    if (projection?.header === SCHEMA_VERSION)
      for (const [key, value] of projection.entries)
        if (key.startsWith(COMMIT_KEY)) commit = key.slice(COMMIT_KEY.length);
        else if (key.startsWith(GIVEN_WAY_KEY)) gaveWay = Number(key.slice(GIVEN_WAY_KEY.length));
        else stored.set(key.slice(0, key.lastIndexOf(KEY_SEPARATOR)), value as KeptAnswer);
    const changes = commit === null ? null : await changesSince(commit, head);
    return new KeptGitAnswers(head, stored, commit, gaveWay, changes?.paths ?? null);
  }

  readonly ask: AskGit = async <T>(question: GitQuestion, read: () => Promise<T>): Promise<T> => {
    const kept = this.find(question);
    if (kept !== null) return kept.value as T;
    const value = await read();
    this.keep(question, value);
    return value;
  };

  /** The answer that still holds, or null when Git has to be asked. */
  find(question: GitQuestion): { readonly value: unknown } | null {
    const name = nameOf(question);
    const kept = this.answers.get(name) ?? this.carried.get(name);
    if (kept === undefined) return null;
    this.answers.set(name, kept);
    return kept;
  }

  keep(question: GitQuestion, value: unknown): void {
    const name = nameOf(question);
    this.answers.set(name, { paths: [...question.paths], value });
    this.asked += 1;
  }

  /**
   * What to store for the next check, or null when that is what was stored. A whole check drops
   * what it did not ask; another keeps that too, because the next may come to ask it.
   */
  snapshot(end: CheckEnd): KeyedPreparationProjection | null {
    const answers = end === "whole" ? this.answers : new Map([...this.carried, ...this.answers]);
    const gaveWay = { whole: 0, gave_way: this.gaveWayInRow + 1, failed: this.gaveWayInRow }[end];
    if (
      this.asked === 0 &&
      this.storedAt === this.head &&
      answers.size === this.storedCount &&
      gaveWay === this.gaveWayInRow
    )
      return null;
    return {
      header: SCHEMA_VERSION,
      entries: [
        [`${COMMIT_KEY}${this.head}`, null],
        ...(gaveWay === 0 ? [] : [[`${GIVEN_WAY_KEY}${gaveWay}`, null] as [string, unknown]]),
        ...[...answers].map(([name, answer]): [string, unknown] => [keyOf(name, answer), answer]),
      ],
    };
  }
}

/**
 * Says of given paths whether commits that changed `changed` touched none of them, no file below
 * one, and nothing that says how Git reads files.
 */
function untouchedBy(changed: ReadonlySet<string>): (paths: readonly string[]) => boolean {
  for (const path of changed) if (posix.basename(path) === ATTRIBUTES_FILE) return () => false;
  const touched = withFoldersAbove(changed);
  const holds = (path: string) => {
    const named = posix.normalize(path).replace(/\/+$/u, "");
    return !(named === "." ? touched.size > 0 : touched.has(named));
  };
  return (paths) => paths.every(holds);
}
