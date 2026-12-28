import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PracticeState } from "../src/practice-state.js";
import { PRACTICE_ROOT, readPracticeState, writePracticeState } from "../src/practice-store.js";
import { now, work } from "./practice-fixture.js";

const checked = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("@lervo/repository-knowledge", async (load) => {
  const actual = await load<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    sanitizePracticeText: (text: string) => {
      checked.texts.push(text);
      return actual.sanitizePracticeText(text);
    },
  };
});

const PRIVATE = "password=fixture-credential";
const at = now.toISOString();
/** Compaction keeps evidence only while a live candidate names its work. */
const candidate = (draft: string | null) =>
  ({
    candidateId: `candidate-${draft}`,
    workDigests: [work.workDigest],
    evidenceHashes: [],
    observedAt: at,
    state: "drafted",
    draft,
  }) as unknown as PracticeState["candidates"][number];
const shape = (digest: string, step = "Bash") => ({
  workDigest: digest,
  digest,
  steps: [step],
  observedAt: at,
});
let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-practice-store-"));
  file = resolve(root, PRACTICE_ROOT, "state.json");
  checked.texts = [];
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
async function stored(change: (state: PracticeState) => void): Promise<PracticeState> {
  const state = await readPracticeState(root);
  change(state);
  await writePracticeState(root, state, now);
  checked.texts = [];
  return readPracticeState(root);
}

describe("the private-text check of a practice state write", () => {
  it.each<[string, (state: PracticeState) => void]>([
    ["works", (state) => state.works.push({ ...work, contextEventId: PRIVATE })],
    [
      "evidence",
      (state) =>
        state.evidence.push({
          work,
          excerpts: [{ path: "a.ts", contentHash: "hash", text: PRIVATE }],
          evidenceHash: "hash",
        } as unknown as PracticeState["evidence"][number]),
    ],
    [
      "candidates",
      (state) => state.candidates.push({ ...candidate("ordinary text"), candidateId: PRIVATE }),
    ],
    [
      "generated",
      (state) =>
        state.generated.push({
          name: PRIVATE,
          exposedAt: at,
        } as unknown as PracticeState["generated"][number]),
    ],
    ["shapes", (state) => state.shapes.push(shape("new", PRIVATE))],
    ["assessed", (state) => state.assessed.push({ workDigest: PRIVATE, at })],
    [
      "funnel",
      (state) => state.funnel.push({ day: "2026-10-31", counts: {}, drops: { token: 1 } }),
    ],
  ])("refuses a new private record in %s and keeps the stored file", async (_list, add) => {
    const state = await stored((value) => value.candidates.push(candidate(null)));
    const before = await readFile(file, "utf8");
    add(state);
    await expect(writePracticeState(root, state, now)).rejects.toThrow("Private practice state.");
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("checks a stored record again once it changed", async () => {
    const state = await stored((value) => value.shapes.push(shape("first"), shape("second")));
    state.shapes[0]!.steps.push(PRIVATE);
    await expect(writePracticeState(root, state, now)).rejects.toThrow("Private practice state.");
  });

  it("checks a record that is stored in another list only", async () => {
    const record = { ...shape("first"), at };
    const state = await stored((value) => value.shapes.push(record));
    state.assessed.push(record);
    await writePracticeState(root, state, now);
    expect(checked.texts).toEqual([JSON.stringify([record])]);
  });

  it("closes an expired candidate whose stored draft the check of today refuses", async () => {
    await stored((value) => value.candidates.push(candidate("ordinary text")));
    // An earlier, looser check let this draft into the file.
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace(/("draft":\s*)"ordinary text"/u, `$1"${PRIVATE}"`), {
      mode: 0o600,
    });
    const state = await readPracticeState(root);
    expect(state.candidates[0]!.draft).toBe(PRIVATE);
    await writePracticeState(root, state, new Date(now.getTime() + 7 * 86_400_000));
    expect((await readPracticeState(root)).candidates).toMatchObject([
      { state: "reviewed_rejected", reason: "assessment_expired", draft: null },
    ]);
  });

  it("closes a candidate with a new private draft and keeps the rest of the write", async () => {
    const state = await stored((value) => value.shapes.push(shape("first")));
    state.candidates.push({ ...candidate(PRIVATE), candidateId: "candidate-new" });
    state.shapes.push(shape("second"));
    await writePracticeState(root, state, now);
    expect(await readFile(file, "utf8")).not.toContain(PRIVATE);
    const written = await readPracticeState(root);
    expect(written.shapes).toHaveLength(2);
    expect(written.candidates).toMatchObject([
      { state: "reviewed_rejected", reason: "private_draft", draft: null },
    ]);
  });

  it("lets go of the draft once it is a skill, and leaves the candidate where it stands", async () => {
    const state = await stored((value) =>
      value.candidates.push({ ...candidate("ordinary text"), state: "exposed" }),
    );
    // Past the time that closes an open candidate.
    await writePracticeState(root, state, new Date(now.getTime() + 8 * 86_400_000));
    expect((await readPracticeState(root)).candidates).toMatchObject([
      { state: "exposed", draft: null },
    ]);
  });

  it("does not check the records the file already holds", async () => {
    const state = await stored((value) => {
      for (let index = 0; index < 500; index += 1) value.shapes.push(shape(`old-${index}`));
    });
    state.shapes.push(shape("new"));
    await writePracticeState(root, state, now);
    expect(checked.texts).toEqual([JSON.stringify([shape("new")])]);
    expect((await readPracticeState(root)).shapes).toHaveLength(501);
  });

  it("does not check the drafts the file already holds", async () => {
    const state = await stored((value) => {
      for (let index = 0; index < 20; index += 1)
        value.candidates.push({ ...candidate("ordinary text"), candidateId: `old-${index}` });
    });
    state.shapes.push(shape("new"));
    await writePracticeState(root, state, now);
    expect(checked.texts).toEqual([JSON.stringify([shape("new")])]);
  });

  it("checks a stored draft again once its candidate changed", async () => {
    await stored((value) => value.candidates.push(candidate("ordinary text")));
    // An earlier, looser check let this draft into the file.
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace(/("draft":\s*)"ordinary text"/u, `$1"${PRIVATE}"`), {
      mode: 0o600,
    });
    const state = await readPracticeState(root);
    state.shapes.push(shape("first"));
    await writePracticeState(root, state, now);
    // Unchanged, it waits for the next cycle and does not stop this write.
    expect((await readPracticeState(root)).candidates).toMatchObject([
      { state: "drafted", draft: PRIVATE },
    ]);
    state.candidates[0]!.evidenceHashes.push("another");
    await writePracticeState(root, state, now);
    expect((await readPracticeState(root)).candidates).toMatchObject([
      { state: "reviewed_rejected", reason: "private_draft", draft: null },
    ]);
  });

  it("checks every record when the stored file cannot be read", async () => {
    const state = await stored((value) => value.shapes.push(shape("first")));
    await writeFile(file, "{", { mode: 0o600 });
    await writePracticeState(root, state, now);
    expect(checked.texts).toEqual([JSON.stringify([shape("first")])]);
    state.shapes.push(shape("second", PRIVATE));
    await writeFile(file, "{", { mode: 0o600 });
    await expect(writePracticeState(root, state, now)).rejects.toThrow("Private practice state.");
  });
});
