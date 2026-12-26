// pli_2d620337: a source of the owner-rule capture report that is there and does not read is named
// with its own code; it is never an empty one, and it hides none of the others.
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  CONVERGENCE_OWNER_HOST_PATH,
  HELD_RULES_ROOT,
  INSTRUCTION_APPLY_FAILURES_PATH,
  INSTRUCTION_CAPTURE_QUEUE_ROOT,
  INSTRUCTION_CAPTURE_STATE_PATH,
  INSTRUCTION_FOLDER_FULL_CODE,
  LONG_OWNER_TURNS_PATH,
  countLongOwnerTurn,
  RULE_SOURCE_ROOT,
  TERMINAL_TEXTS_PATH,
} from "@lervo/repository-knowledge-runtime";
import { DURABLE_INSTRUCTION_CANDIDATE_ROOT } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  captureSourceAttentionItems,
  captureSourceCompactLines,
} from "../src/capture-source-attention.js";
import { readInstructionCaptureAttention } from "../src/instruction-capture-attention-read.js";
import {
  instructionCaptureAttentionItems,
  instructionCaptureCompactLines,
} from "../src/instruction-capture-attention.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { heldOwnerWordsPath } from "../src/owner-words-held.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const DENIED = 0o000;
const RULE = `rule_${"a".repeat(24)}`;
const OTHER_RULE = `rule_${"b".repeat(24)}`;
const CAPTURE = `kcap_${"a".repeat(24)}`;
const RULE_FOLDER = "docs/instructions/generated";
const SET_ASIDE_FOLDER = ".lervo/state/knowledge/set-aside";

/** A record another version wrote: JSON, and of a shape this one does not know. */
const UNKNOWN_SHAPE = JSON.stringify({ schemaVersion: 99, kinds: { unkept: { count: 3 } } });

/** The source of a rule that no longer says what the section it cites says. */
const divergedSource = (ruleId: string) =>
  JSON.stringify({
    schemaVersion: 1,
    ruleId,
    recordedAt: "2026-12-26T00:00:00.000Z",
    messages: [],
    sentences: [],
    ownerWords: [],
    citedSections: [
      {
        path: "docs/x.md",
        heading: "H",
        contentHash: "c".repeat(64),
        diverged: { contentHash: null, at: "2026-12-26T00:00:00.000Z", reasonIds: [] },
      },
    ],
  });

type Plant = (root: string) => Promise<void>;

async function put(path: string, text: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { mode });
}

const denied =
  (path: string): Plant =>
  (root) =>
    put(resolve(root, path), "{}", DENIED);

/** A file where the folder belongs. */
const noFolder =
  (path: string): Plant =>
  async (root) => {
    await rm(resolve(root, path), { recursive: true, force: true });
    await put(resolve(root, path), "not a folder");
  };

/** A damaged record that cannot be moved aside either. */
const stuck =
  (path: string): Plant =>
  async (root) => {
    await put(resolve(root, path), "not json");
    await noFolder(SET_ASIDE_FOLDER)(root);
  };

const sourcesOf = async (root: string) => {
  const input = await readInstructionCaptureAttention(root);
  return instructionCaptureAttentionItems(input).flatMap((item) =>
    item.kind === "instruction_capture_source_unreadable" ? [item] : [],
  );
};

const PLANTED: readonly (readonly [string, string | null, string | null, Plant])[] = [
  [
    "instruction_candidates_unreadable",
    DURABLE_INSTRUCTION_CANDIDATE_ROOT,
    "ENOTDIR",
    noFolder(DURABLE_INSTRUCTION_CANDIDATE_ROOT),
  ],
  [
    "instruction_capture_state_unreadable",
    INSTRUCTION_CAPTURE_STATE_PATH,
    "EACCES",
    denied(INSTRUCTION_CAPTURE_STATE_PATH),
  ],
  ["held_owner_rules_unreadable", HELD_RULES_ROOT, "ENOTDIR", noFolder(HELD_RULES_ROOT)],
  [
    "instruction_capture_queue_unreadable",
    INSTRUCTION_CAPTURE_QUEUE_ROOT,
    "ENOTDIR",
    noFolder(INSTRUCTION_CAPTURE_QUEUE_ROOT),
  ],
  ["applied_owner_rules_unreadable", RULE_FOLDER, "ENOTDIR", noFolder(RULE_FOLDER)],
  [
    "rule_apply_authority_unreadable",
    CONVERGENCE_OWNER_HOST_PATH,
    null,
    denied(CONVERGENCE_OWNER_HOST_PATH),
  ],
  [
    "instruction_apply_failures_unreadable",
    INSTRUCTION_APPLY_FAILURES_PATH,
    "EEXIST",
    stuck(INSTRUCTION_APPLY_FAILURES_PATH),
  ],
  ["terminal_texts_unreadable", TERMINAL_TEXTS_PATH, "EACCES", denied(TERMINAL_TEXTS_PATH)],
  ["long_owner_turns_unreadable", LONG_OWNER_TURNS_PATH, "EACCES", denied(LONG_OWNER_TURNS_PATH)],
  ["rule_sources_unreadable", RULE_SOURCE_ROOT, "ENOTDIR", noFolder(RULE_SOURCE_ROOT)],
];

describe("a capture source that is there and does not read", () => {
  it("is none while every source is missing", async () => {
    expect(await sourcesOf((await repository()).root)).toEqual([]);
  });

  it.each(PLANTED)("%s is unknown, with its path and cause", async (code, path, cause, plant) => {
    const { root } = await repository();
    await plant(root);
    const items = await sourcesOf(root);
    expect(items).toMatchObject([
      {
        itemId: `instruction_capture_source_unreadable:${code}`,
        state: "observed",
        code,
        path,
        cause,
        unreadRecords: null,
        actionOwner: "agent",
        requiresUserAction: false,
        blocking: false,
      },
    ]);
    expect(items[0]!.instruction.startsWith(`${code}: `)).toBe(true);
    const lines = instructionCaptureCompactLines(await readInstructionCaptureAttention(root));
    expect(lines.filter((line) => line.includes(code))).toHaveLength(1);
  });

  it("is named for the owner's words given up, which rest in the Lervo home", async () => {
    const { root } = await repository();
    await put(heldOwnerWordsPath(), "not json");
    expect(await sourcesOf(root)).toMatchObject([
      { code: "dropped_owner_words_unreadable", path: heldOwnerWordsPath(), unreadRecords: null },
    ]);
  });

  it("hides no other source: each planted failure is named, and what reads is shown", async () => {
    const { root } = await repository();
    const shown = "long_owner_turns_unreadable";
    const planted = PLANTED.filter(([code]) => code !== shown);
    for (const [, , , plant] of planted) await plant(root);
    await countLongOwnerTurn(root, "unkept", 70_000, new Date());
    const items = instructionCaptureAttentionItems(await readInstructionCaptureAttention(root));
    expect(
      items.flatMap((item) =>
        item.kind === "instruction_capture_source_unreadable" ? [item.code] : [],
      ),
    ).toEqual(planted.map(([code]) => code));
    expect(items.find(({ kind }) => kind === "owner_turns_too_long")).toMatchObject({
      unkept: { count: 1, largestBytes: 70_000 },
    });
  });

  it("is named for the count of a full rule folder that cannot be listed", async () => {
    const { root } = await repository();
    const at = new Date().toISOString();
    const failure = {
      code: INSTRUCTION_FOLDER_FULL_CODE,
      firstFailedAt: at,
      lastFailedAt: at,
      attempts: 1,
    };
    const failures = {
      schemaVersion: 1,
      failures: { [`kinstruction_${"c".repeat(24)}`]: failure },
    };
    await put(resolve(root, INSTRUCTION_APPLY_FAILURES_PATH), JSON.stringify(failures));
    await noFolder(RULE_FOLDER)(root);
    expect(await sourcesOf(root)).toMatchObject([
      { code: "applied_owner_rules_unreadable", cause: "ENOTDIR" },
      { code: "owner_rule_folder_capacity_unreadable", cause: "ENOTDIR", unreadRecords: null },
    ]);
  });

  it("counts the records that do not read beside those that do", async () => {
    const { root } = await repository();
    await put(resolve(root, RULE_FOLDER, `${RULE}.md`), "no heading\n");
    await put(
      resolve(root, RULE_FOLDER, `rule_${"b".repeat(24)}.md`),
      "---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n---\n# Keep both hosts\n\nBody.\n",
    );
    expect(await sourcesOf(root)).toMatchObject([
      { code: "applied_owner_rules_unreadable", unreadRecords: 1, cause: null },
    ]);
    expect((await readInstructionCaptureAttention(root)).applied).toMatchObject({
      totalCount: 2,
      rules: [{ title: "Keep both hosts" }],
    });
  });

  it("counts one record of an unknown shape in the queue and among the held rules", async () => {
    const { root } = await repository();
    for (const folder of [INSTRUCTION_CAPTURE_QUEUE_ROOT, HELD_RULES_ROOT])
      await put(resolve(root, folder, `${CAPTURE}.json`), UNKNOWN_SHAPE);
    expect(await sourcesOf(root)).toMatchObject([
      { code: "held_owner_rules_unreadable", unreadRecords: 1, cause: null },
      { code: "instruction_capture_queue_unreadable", unreadRecords: 1, cause: null },
    ]);
  });

  it("counts a rule source that access denies, and still shows a rule that diverged", async () => {
    const { root } = await repository();
    await denied(`${RULE_SOURCE_ROOT}/${RULE}.json`)(root);
    await put(resolve(root, RULE_SOURCE_ROOT, `${OTHER_RULE}.json`), divergedSource(OTHER_RULE));
    expect(await sourcesOf(root)).toMatchObject([
      { code: "rule_sources_unreadable", unreadRecords: 1, cause: "EACCES" },
    ]);
    const { citedDiverged } = await readInstructionCaptureAttention(root);
    expect(citedDiverged?.map(({ ruleId }) => ruleId)).toEqual([OTHER_RULE]);
  });

  it.each([
    ["a rule source", `${RULE_SOURCE_ROOT}/${RULE}.json`, UNKNOWN_SHAPE],
    ["another rule's source", `${RULE_SOURCE_ROOT}/${RULE}.json`, divergedSource(OTHER_RULE)],
    ["the long turns", LONG_OWNER_TURNS_PATH, UNKNOWN_SHAPE],
    ["the long turns as a list", LONG_OWNER_TURNS_PATH, "[1]"],
  ])("is moved aside whole and listed when its shape is unknown: %s", async (_name, path, text) => {
    const { root } = await repository();
    await put(resolve(root, path), text);
    const { items } = await inspectOperatingAttention({ repositoryRoot: root });
    expect(items.find((item) => item.kind === "private_records_set_aside")).toMatchObject({
      count: 1,
      records: [{ path, reason: "shape" }],
    });
    expect(await readdir(resolve(root, SET_ASIDE_FOLDER))).toHaveLength(1);
  });

  it.each([
    ["json", 0o600],
    ["access", DENIED],
  ])("is listed by the same report that moved it aside (%s)", async (reason, mode) => {
    const { root } = await repository();
    // The resident reads the apply failures before its other work, so a denied one moves too.
    await put(resolve(root, INSTRUCTION_APPLY_FAILURES_PATH), "not json", mode);
    const { items } = await inspectOperatingAttention({ repositoryRoot: root });
    expect(items.find((item) => item.kind === "private_records_set_aside")).toMatchObject({
      count: 1,
      records: [{ path: INSTRUCTION_APPLY_FAILURES_PATH, reason }],
    });
    expect(await sourcesOf(root)).toEqual([]);
  });

  it("is listed with each other damaged file that was moved aside", async () => {
    const { root } = await repository();
    const damaged = [INSTRUCTION_APPLY_FAILURES_PATH, INSTRUCTION_CAPTURE_STATE_PATH];
    for (const path of damaged) await put(resolve(root, path), "not json");
    const { items } = await inspectOperatingAttention({ repositoryRoot: root });
    const aside = items.find((item) => item.kind === "private_records_set_aside");
    expect(aside).toMatchObject({ count: damaged.length });
    expect(
      aside?.kind === "private_records_set_aside" && aside.records.map(({ path }) => path).sort(),
    ).toEqual([...damaged].sort());
    expect(await readdir(resolve(root, SET_ASIDE_FOLDER))).toHaveLength(damaged.length);
  });
});

describe("the text of an unread source", () => {
  const whole = { source: "terminalTexts", records: null, cause: null } as const;
  const some = { source: "queue", records: 3, cause: null } as const;

  it("shows no number while the number is unknown, and the exact one when it is known", () => {
    const [counted, unknown] = captureSourceAttentionItems([whole, some]);
    expect(unknown!.instruction).not.toMatch(/\b\d+\b|null|undefined/u);
    expect(counted!.instruction).toMatch(/\b3\b/u);
    expect(counted!.unreadRecords).toBe(3);
  });

  it("is one compact line that puts every code first, and none for none", () => {
    expect(captureSourceCompactLines([])).toEqual([]);
    const lines = captureSourceCompactLines([whole, some]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^instruction_capture_queue_unreadable, terminal_texts_unreadable: /u);
  });
});
