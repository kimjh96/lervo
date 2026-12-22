import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { convergenceSourceFingerprint } from "../src/source-fingerprint.js";
import {
  readCaptureExchangeWait,
  writeCaptureExchangeWait,
} from "../src/instruction-capture-exchange-wait.js";
import { INSTRUCTION_CAPTURE_ROOT } from "../src/instruction-capture-private-file.js";
import { readPracticeState, writePracticeState } from "../src/practice-store.js";
import {
  TERMINAL_SKILL_BATCH_MILLISECONDS,
  TERMINAL_SKILL_QUEUE,
  terminalSkillQueueDueAt,
} from "../src/terminal-skill-queue.js";
import { clearOfFenceTimeWindowBoundary, fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function observed() {
  const f = await fixture();
  fixtures.push(f);
  await clearOfFenceTimeWindowBoundary();
  return {
    f,
    observe: () => convergenceSourceFingerprint({ repositoryRoot: f.root, events: f.events }),
  };
}

it("lets a queued terminal turn fall due ten minutes after it was written, not wake at once (ADR-0727)", async () => {
  const { f, observe } = await observed();
  const before = await observe();
  expect(terminalSkillQueueDueAt(f.root)).toBeNull();
  const queue = resolve(f.root, TERMINAL_SKILL_QUEUE);
  await mkdir(queue, { recursive: true });
  const record = resolve(queue, "evt_queuedturn0001.json");
  await writeFile(record, "{}\n");
  // Whole seconds, so every filesystem stores the time exactly.
  const written = Math.floor(Date.now() / 1000) * 1000;
  await utimes(record, written / 1000, written / 1000);
  const queued = await observe();
  // Before ADR-0727 the queue directory's metadata was in the fence, so each turn's end woke a cycle.
  expect(queued.fingerprint).toBe(before.fingerprint);
  expect(terminalSkillQueueDueAt(f.root)).toBe(written + TERMINAL_SKILL_BATCH_MILLISECONDS);
  expect(queued.localWakeAt).toBeLessThanOrEqual(written + TERMINAL_SKILL_BATCH_MILLISECONDS);
  // Once the oldest turn has waited the batch delay, the queue is due work and no cycle skips it.
  const old = (written - TERMINAL_SKILL_BATCH_MILLISECONDS - 60_000) / 1000;
  await utimes(record, old, old);
  expect((await observe()).earliestAvailableAt).toBeLessThanOrEqual(Date.now());
});

it("ignores the resident's own practice state writes unless something in it falls due (ADR-0727)", async () => {
  const { f, observe } = await observed();
  const now = new Date();
  await writePracticeState(f.root, await readPracticeState(f.root), now);
  const before = await observe();
  const state = await readPracticeState(f.root);
  state.assessed.push({ workDigest: `sha256:${"a".repeat(64)}`, at: now.toISOString() });
  await writePracticeState(f.root, state, now);
  // Before ADR-0727 the file's metadata was in the fence, so a cycle's own write woke the next one.
  expect((await observe()).fingerprint).toBe(before.fingerprint);
});

it("wakes when an open record's quiet time ends, and counts work records only while one waits (ADR-0727)", async () => {
  const { f, observe } = await observed();
  // A clock the test holds, at midday UTC, so the next UTC day is never the earlier wake.
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 12), toFake: ["Date"] });
  expect(readCaptureExchangeWait(f.root)).toEqual({ waiting: false, releaseAt: null, records: [] });
  const releaseAt = Date.now() + 60_000;
  await writeCaptureExchangeWait(f.root, releaseAt, []);
  expect(readCaptureExchangeWait(f.root)).toEqual({ waiting: true, releaseAt, records: [] });
  expect((await observe()).localWakeAt).toBe(releaseAt);
  await writeCaptureExchangeWait(f.root, null, []);
  expect(readCaptureExchangeWait(f.root)).toEqual({ waiting: false, releaseAt: null, records: [] });
  // A file the fence cannot read keeps work records waking it, with no time to wake at.
  await writeFile(resolve(f.root, INSTRUCTION_CAPTURE_ROOT, "exchange-wait.json"), "not json");
  expect(readCaptureExchangeWait(f.root)).toEqual({
    waiting: true,
    releaseAt: null,
    records: null,
  });
});

it("wakes at the next UTC day when that comes before an open record's quiet time ends (ADR-0727)", async () => {
  const { f, observe } = await observed();
  const now = Date.UTC(2026, 11, 18, 23, 59, 30);
  vi.useFakeTimers({ now, toFake: ["Date"] });
  await writeCaptureExchangeWait(f.root, now + 60_000, []);
  expect((await observe()).localWakeAt).toBe(Date.UTC(2026, 11, 19));
});
