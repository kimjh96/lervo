import { chmod, lstat, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";
import { practiceFunnel, type PracticeState } from "./practice-state.js";
import { sanitizePracticeText } from "@lervo/repository-knowledge";

export const PRACTICE_ROOT = ".lervo/state/knowledge/practice";
const DAY = 86_400_000;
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

export function compactPracticeState(state: PracticeState, now: Date): void {
  const age = (at: string) => now.getTime() - Date.parse(at);
  for (const candidate of state.candidates) {
    if (
      age(candidate.observedAt) >= 7 * DAY &&
      ["assessed", "unresolved", "drafted", "reviewed_accepted"].includes(candidate.state) &&
      !candidate.commit
    ) {
      candidate.state = "reviewed_rejected";
      candidate.reason = "assessment_expired";
      // Nothing reads a closed draft, and one that today's check refuses would fail every write.
      candidate.draft = null;
      practiceFunnel(state, now, "accepted", "assessment_expired");
    }
  }
  const retained = new Set(
    state.candidates
      .filter(
        (c) =>
          ![
            "reviewed_rejected",
            "materialized",
            "published",
            "exposed",
            "used",
            "retired",
          ].includes(c.state),
      )
      .flatMap((c) => c.workDigests),
  );
  state.works = state.works
    .filter(
      (w) =>
        age(w.observedAt) < 7 * DAY &&
        (!state.assessed.some((a) => a.workDigest === w.workDigest) || retained.has(w.workDigest)),
    )
    .slice(-128);
  state.evidence = state.evidence
    .filter((e) => retained.has(e.work.workDigest) && age(e.work.observedAt) < 7 * DAY)
    .slice(-64);
  state.shapes = state.shapes.filter((s) => age(s.observedAt) < 30 * DAY).slice(-2048);
  state.assessed = state.assessed.filter((a) => age(a.at) < 8 * DAY).slice(-1024);
  state.candidates = state.candidates
    .filter(
      (c) =>
        age(c.observedAt) < 90 * DAY ||
        retained.has(c.workDigests[0]!) ||
        state.generated.some((g) => g.candidateId === c.candidateId),
    )
    .slice(-1024);
  state.funnel = state.funnel.filter((row) => age(`${row.day}T00:00:00Z`) < 32 * DAY).slice(-32);
  if (state.generated.length > 1024) throw new Error("Practice skill registry is full.");
}

/**
 * The records of `state` that the stored state does not hold byte for byte. A stored record passed
 * the private-text check when it was written, so only these need it. Checking the whole state cost
 * 0.7 s of CPU for each observed turn once the lists were full.
 */
function recordsNotStored(state: PracticeState, stored: unknown): unknown[] {
  const lists = (stored ?? {}) as Partial<Record<keyof PracticeState, unknown>>;
  return RECORD_LISTS.flatMap((name) => {
    const list = lists[name];
    const kept = new Set(Array.isArray(list) ? list.map((record) => JSON.stringify(record)) : []);
    return (state[name] as unknown[]).filter((record) => !kept.has(JSON.stringify(record)));
  });
}

export async function writePracticeState(
  root: string,
  state: PracticeState,
  now: Date,
): Promise<void> {
  compactPracticeState(state, now);
  for (const work of state.works) work.reply = sanitizePracticeText(work.reply);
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
  const serialized = JSON.stringify(state);
  if (Buffer.byteLength(serialized) > MAXIMUM_STATE_BYTES)
    throw new Error("Practice state exceeds its bound.");
  const target = resolve(root, PRACTICE_ROOT, "state.json");
  const previous = await readPrivateJsonFile(target, MAXIMUM_STATE_BYTES);
  const stored = previous.status === "read" ? previous.value : null;
  if (stored !== null && JSON.stringify(stored) === serialized) return;
  const added = JSON.stringify(recordsNotStored(state, stored));
  if (sanitizePracticeText(added) !== added) throw new TypeError("Private practice state.");
  await writePrivateJsonFile(target, state);
}
