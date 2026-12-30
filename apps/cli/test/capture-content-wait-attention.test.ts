// Owner turns that wait because a stored rule record did not open are shown with their cause.
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { enqueueInstructionCapture } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";

import { readInstructionCaptureAttention } from "../src/instruction-capture-attention-read.js";
import {
  instructionCaptureAttentionItems,
  instructionCaptureCompactLines,
  instructionCaptureStep,
} from "../src/instruction-capture-attention.js";

const QUEUE = ".lervo/state/knowledge/instruction-capture/queue";
const SINCE = "2026-12-30T01:00:00.000Z";
let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-content-wait-"));
  await mkdir(join(root, ".lervo"), { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Queues an owner turn, which waits for stored content when `cause` is given. */
async function queued(ownerTurn: string, cause?: string, since = SINCE): Promise<void> {
  const result = await enqueueInstructionCapture({
    repositoryRoot: root,
    source: "terminal_prompt",
    provider: "claude",
    ownerTurn,
    precedingAgentTurn: null,
    conversation: null,
    now: new Date(),
  });
  if (result.status !== "queued") throw new Error(result.status);
  if (cause === undefined) return;
  const file = join(root, QUEUE, `${result.captureId}.json`);
  const record = JSON.parse(await readFile(file, "utf8")) as object;
  await writeFile(file, JSON.stringify({ ...record, contentWait: { cause, since, tries: 1 } }));
  await chmod(file, 0o600);
}

it("counts the waiting turns once per host, from the first, with each cause", async () => {
  await queued("Keep the notes short.");
  await queued("Date every note.", "EMFILE", "2026-12-30T02:00:00.000Z");
  await queued("Sign every note.", "EACCES");

  const input = await readInstructionCaptureAttention(root);
  const items = instructionCaptureAttentionItems(input).filter(
    (item) => item.kind === "instruction_capture_blocked",
  );

  expect(items).toMatchObject([
    {
      reasonCode: "knowledge_content_unread_now",
      queuedCount: 2,
      since: SINCE,
      requiresUserAction: false,
      instruction: expect.stringContaining("(EACCES, EMFILE)") as string,
    },
  ]);
  expect(instructionCaptureStep(items[0]!)).toMatchObject({
    waitingSince: SINCE,
    recommendation: "Read the stored record again at the next try",
    inspectCommand: "lervo knowledge instruction capture",
  });
  expect(instructionCaptureCompactLines(input)).toContain(items[0]!.instruction);
});

it("says nothing while every queued turn only waits its turn", async () => {
  await queued("Keep the notes short.");

  const input = await readInstructionCaptureAttention(root);

  expect(input.contentWaits).toBeNull();
  expect(instructionCaptureCompactLines(input)).toEqual([]);
});
