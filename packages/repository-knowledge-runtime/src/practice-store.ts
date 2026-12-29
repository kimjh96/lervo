import { chmod, lstat, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";
import { compactPracticeState } from "./practice-retention.js";
import type { PracticeState } from "./practice-state.js";
import { sanitizePracticeText } from "@lervo/repository-knowledge";

export const PRACTICE_ROOT = ".lervo/state/knowledge/practice";
const MAXIMUM_STATE_BYTES = 16 * 1024 * 1024;
/**
 * Every list of records the state holds. The type asks for each member of the state, so a new list
 * left out here fails the type check, and so does a new member that is not a list: a write would
 * keep either one without the private-text check.
 */
const RECORD_LISTS = Object.keys({
  works: true,
  evidence: true,
  candidates: true,
  generated: true,
  shapes: true,
  assessed: true,
  funnel: true,
} satisfies {
  [Name in PracticeMember]: PracticeState[Name] extends readonly unknown[] ? true : never;
}) as PracticeMember[];
type PracticeMember = Exclude<keyof PracticeState, "schemaVersion">;

async function assertPrivateParents(root: string): Promise<void> {
  let path = resolve(root);
  for (const part of PRACTICE_ROOT.split("/")) {
    path = resolve(path, part);
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (stat === null) return;
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Unsafe practice state directory.");
  }
}

export async function readPracticeState(root: string): Promise<PracticeState> {
  await assertPrivateParents(root);
  const result = await readPrivateJsonFile(
    resolve(root, PRACTICE_ROOT, "state.json"),
    MAXIMUM_STATE_BYTES,
  );
  if (result.status === "invalid") throw new Error("Invalid private practice state.");
  if (result.status === "read") {
    const value = result.value as PracticeState;
    if (value.schemaVersion !== 1 || !RECORD_LISTS.every((name) => Array.isArray(value[name])))
      throw new Error("Invalid private practice state.");
    return value;
  }
  return {
    schemaVersion: 1,
    works: [],
    evidence: [],
    candidates: [],
    generated: [],
    shapes: [],
    assessed: [],
    funnel: [],
  };
}

/**
 * Says whether the stored state holds a record byte for byte in the list of that name. Such a
 * record passed the private-text check when it was written, so a write checks only the others.
 * Checking the whole state cost 0.7 s of CPU for each observed turn once the lists were full.
 */
function storedRecords(stored: unknown): (name: PracticeMember, record: unknown) => boolean {
  const lists = (stored ?? {}) as Partial<Record<PracticeMember, unknown>>;
  const kept = new Map(
    RECORD_LISTS.map((name) => {
      const list = lists[name];
      return [name, new Set(Array.isArray(list) ? list.map((r) => JSON.stringify(r)) : [])];
    }),
  );
  return (name, record) => kept.get(name)!.has(JSON.stringify(record));
}

export async function writePracticeState(
  root: string,
  state: PracticeState,
  now: Date,
): Promise<void> {
  let path = resolve(root);
  for (const part of PRACTICE_ROOT.split("/")) {
    path = resolve(path, part);
    await mkdir(path, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Unsafe practice state directory.");
    await chmod(path, 0o700);
  }
  const target = resolve(root, PRACTICE_ROOT, "state.json");
  const previous = await readPrivateJsonFile(target, MAXIMUM_STATE_BYTES);
  const stored = previous.status === "read" ? previous.value : null;
  const isStored = storedRecords(stored);
  compactPracticeState(state, now, (candidate) => isStored("candidates", candidate));
  for (const work of state.works) work.reply = sanitizePracticeText(work.reply);
  const serialized = JSON.stringify(state);
  if (Buffer.byteLength(serialized) > MAXIMUM_STATE_BYTES)
    throw new Error("Practice state exceeds its bound.");
  if (stored !== null && JSON.stringify(stored) === serialized) return;
  const added = JSON.stringify(
    RECORD_LISTS.flatMap((name) =>
      (state[name] as unknown[]).filter((record) => !isStored(name, record)),
    ),
  );
  if (sanitizePracticeText(added) !== added) throw new TypeError("Private practice state.");
  await writePrivateJsonFile(target, state);
}
