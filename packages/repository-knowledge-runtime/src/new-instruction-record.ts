// ADR-1219: keeps what the base branch's instructions say now that they did not say ten days ago,
// for the hooks to tell. The resident brings it up to date beside the repository's health, since it
// asks Git and a hook must not. Each text has the number of the change that brought it, so a session
// is told only what it was not told before.
import { resolve } from "node:path";

import { execFile } from "@lervo/bounded-process";
import {
  INSTRUCTION_ENTRYPOINT_PATH,
  linkedInstructionDocuments,
  newInstructionText,
  saysInstruction,
  type ChangedInstructionSections,
  type NewInstructionText,
} from "@lervo/repository-knowledge";
import { promisify } from "node:util";

import { baseBranchRef, repositoryBaseBranch } from "./checkout-base-branch.js";
import { readRevisionFiles } from "./knowledge-output-format-scope.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

const execute = promisify(execFile);
const GIT_TIMEOUT_MS = 20_000;
const MAXIMUM_OUTPUT_BYTES = 1024 * 1024;

const RECORD_PATH = ".lervo/state/new-instructions.json";
const MAXIMUM_RECORD_BYTES = 1024 * 1024;
/** How long an instruction is told as new; by then most folders hold it and most agents met it. */
export const NEW_INSTRUCTION_DAYS = 10;
const DAY_MS = 86_400_000;

/** One new statement, and the change that brought it, which it keeps wherever its text moves. */
export interface RecordedStatement {
  readonly text: string;
  readonly sequence: number;
}

/** A section's new text. */
export interface RecordedInstruction extends Omit<NewInstructionText, "statements"> {
  readonly statements: readonly RecordedStatement[];
}

/** A statement that was new and that the instructions no longer make. */
export interface WithdrawnInstruction extends RecordedStatement {
  readonly path: string;
  readonly heading: string;
  /** The change that took it away. */
  readonly withdrawnSequence: number;
  readonly withdrawnAt: string;
}

export interface NewInstructionRecord {
  readonly schemaVersion: 1;
  /** The base branch as people name it, its commit, and the commit it is compared with. */
  readonly branch: string;
  readonly revision: string;
  readonly since: string;
  /**
   * The number of the newest change: when it was seen, in milliseconds, or one more than the last. It
   * only grows, also past a record that was lost, so no session takes a new text for one it was told.
   */
  readonly sequence: number;
  readonly texts: readonly RecordedInstruction[];
  readonly changed: readonly ChangedInstructionSections[];
  readonly withdrawn: readonly WithdrawnInstruction[];
}

async function git(root: string, args: readonly string[]): Promise<string> {
  const options = { cwd: root, timeout: GIT_TIMEOUT_MS, maxBuffer: MAXIMUM_OUTPUT_BYTES };
  return (await execute("git", [...args], options)).stdout.trim();
}

/** The code of a record that is there and cannot be read. The next change is written over it. */
export const NEW_INSTRUCTIONS_UNREADABLE = "new_instructions_unreadable";

type KeptRecord =
  { status: "absent" | "invalid" } | { status: "read"; record: NewInstructionRecord };

async function keptRecord(root: string): Promise<KeptRecord> {
  const read = await readPrivateJsonFile(resolve(root, RECORD_PATH), MAXIMUM_RECORD_BYTES);
  if (read.status !== "read") return read;
  const value = read.value as Partial<NewInstructionRecord> | null;
  return value?.schemaVersion === 1 && Number.isSafeInteger(value.sequence)
    ? { status: "read", record: value as NewInstructionRecord }
    : { status: "invalid" };
}

/** What the record holds; null when there is none yet. One that cannot be read is an error. */
export async function readNewInstructions(root: string): Promise<NewInstructionRecord | null> {
  const kept = await keptRecord(root);
  if (kept.status === "invalid")
    throw Object.assign(new Error(`${RECORD_PATH} cannot be read.`), {
      code: NEW_INSTRUCTIONS_UNREADABLE,
    });
  return kept.status === "read" ? kept.record : null;
}

/** The base branch's commit, and the one ten days before it or, in a younger repository, its first. */
async function comparedCommits(root: string, now: Date) {
  const name = await repositoryBaseBranch(root);
  const base = name === null ? null : await baseBranchRef(root, name);
  if (base === null) return null;
  const revision = await git(root, ["rev-parse", "--verify", `${base.ref}^{commit}`]);
  const before = new Date(now.getTime() - NEW_INSTRUCTION_DAYS * DAY_MS).toISOString();
  const history = ["rev-list", "--first-parent"];
  const earlier = await git(root, [...history, "-1", `--before=${before}`, revision]);
  const first = async () =>
    (await git(root, [...history, "--max-parents=0", revision])).split("\n");
  const since = earlier !== "" ? earlier : (await first()).at(-1)!;
  return { branch: base.ref.replace(/^refs\/(?:heads|remotes)\//u, ""), revision, since };
}

async function instructionsAt(root: string, revision: string, paths: readonly string[]) {
  const path = INSTRUCTION_ENTRYPOINT_PATH;
  const content = (await readRevisionFiles(root, revision, [path])).get(path);
  const linked = content === undefined ? [] : linkedInstructionDocuments({ path, content });
  const documents = await readRevisionFiles(root, revision, [...new Set([...linked, ...paths])]);
  return new Map([...(content === undefined ? [] : [[path, content] as const]), ...documents]);
}

/** The new texts of `revision`, whose names are only the files that commit holds. */
async function textsBetween(root: string, since: string, revision: string) {
  const now = await instructionsAt(root, revision, []);
  const before = await instructionsAt(root, since, [...now.keys()]);
  const found = newInstructionText({ entryPath: INSTRUCTION_ENTRYPOINT_PATH, before, now });
  const names = [...new Set(found.texts.flatMap((text) => text.names))];
  const listed =
    names.length === 0 ? "" : await git(root, ["ls-tree", "--name-only", revision, "--", ...names]);
  const held = new Set(listed.split("\n"));
  const texts = found.texts.map((text) => ({
    ...text,
    names: text.names.filter((name) => held.has(name)),
  }));
  return { ...found, texts, now };
}

/**
 * The record after the base branch moved. A statement that was there keeps its number, also when the
 * ones beside it came, left, or grew old; every other gets the next one. One that is no longer new
 * because its ten days ended is dropped; one that the documents no longer make is withdrawn, and is
 * kept as such for as long as a new one is, unless they make it again.
 */
export function movedInstructions(
  last: NewInstructionRecord | null,
  found: Pick<NewInstructionRecord, "branch" | "revision" | "since" | "changed"> & {
    readonly texts: readonly NewInstructionText[];
    /** Whether any of the instruction documents says a statement now. */
    readonly says: (statement: string) => boolean;
  },
  now: Date,
): NewInstructionRecord {
  const { texts, says, ...compared } = found;
  const next = Math.max(now.getTime(), (last?.sequence ?? 0) + 1);
  const before = (last?.texts ?? []).flatMap(({ path, heading, statements }) =>
    statements.map((statement) => ({ path, heading, ...statement })),
  );
  const known = new Map(before.map(({ text, sequence }) => [text, sequence]));
  const made = new Set(texts.flatMap(({ statements }) => statements));
  const withdrawnNow = before
    .filter(({ text }) => !made.has(text) && !says(text))
    .map((statement) => ({
      ...statement,
      withdrawnSequence: next,
      withdrawnAt: now.toISOString(),
    }));
  const standsWithdrawn = ({ withdrawnAt, text }: WithdrawnInstruction) =>
    now.getTime() - Date.parse(withdrawnAt) < NEW_INSTRUCTION_DAYS * DAY_MS && !says(text);
  const isNews = withdrawnNow.length > 0 || [...made].some((text) => !known.has(text));
  return {
    schemaVersion: 1,
    ...compared,
    sequence: isNews ? next : (last?.sequence ?? 0),
    texts: texts.map((section) => ({
      ...section,
      statements: section.statements.map((text) => ({ text, sequence: known.get(text) ?? next })),
    })),
    withdrawn: [...(last?.withdrawn ?? []).filter(standsWithdrawn), ...withdrawnNow],
  };
}

/**
 * Brings the record up to the base branch. It reads documents only when that branch or the commit it
 * is compared with moved. A repository without a base branch keeps no record, and its sessions are
 * told nothing.
 */
export async function refreshNewInstructions(root: string, now: Date): Promise<void> {
  const compared = await comparedCommits(root, now);
  if (compared === null) return;
  const kept = await keptRecord(root);
  const last = kept.status === "read" ? kept.record : null;
  const { branch, revision, since } = compared;
  if (last?.branch === branch && last.revision === revision && last.since === since) return;
  const { texts, changed, now: documents } = await textsBetween(root, since, revision);
  const says = (statement: string) =>
    [...documents.values()].some((content) => saysInstruction(content, statement));
  const record = movedInstructions(last, { ...compared, texts, changed, says }, now);
  await writePrivateJsonFile(resolve(root, RECORD_PATH), record);
}
