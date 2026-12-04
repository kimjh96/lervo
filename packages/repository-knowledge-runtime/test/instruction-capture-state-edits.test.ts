import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  compactInstructionCaptureState,
  readInstructionCaptureState,
  writeInstructionCaptureState,
  type HeldCapture,
  type InstructionCaptureState,
} from "../src/instruction-capture-state.js";
import {
  dismissHeldCapture,
  reopenClosedStateCapture,
  writeCycleState,
} from "../src/instruction-capture-state-edits.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const at = (day: number) => new Date(Date.UTC(2026, 11, day, 1));
const item = (id: string, extra: Partial<HeldCapture> = {}): HeldCapture => ({
  captureId: `kcap_${id.repeat(24)}`,
  kind: "decision",
  source: "conversation",
  title: `Item ${id}`,
  statement: `Statement ${id}.`,
  subjectKey: null,
  summaryHash: `sha256:${id.repeat(64)}`,
  capturedAt: at(1).toISOString(),
  ...extra,
});

/** A state file holding `a`, with `b` closed by an earlier review. */
async function setup(): Promise<{ root: string; state: InstructionCaptureState }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-capture-state-edits-"));
  roots.push(root);
  const empty = await readInstructionCaptureState(root);
  await writeInstructionCaptureState(
    root,
    {
      ...empty,
      held: [item("a")],
      closed: [item("b", { closed: { at: at(2).toISOString(), reasonId: "covered_by:rule_x" } })],
    },
    at(2),
  );
  return { root, state: await readInstructionCaptureState(root) };
}

describe("edits to the capture state while a cycle runs (pli_c151ae00)", () => {
  it("keeps an item reopened while a cycle ran, instead of closing it again", async () => {
    const { root, state } = await setup();
    const base = structuredClone(state);
    expect(await reopenClosedStateCapture(root, item("b").captureId, at(3))).toBe(true);
    // The cycle wrote what it read, plus its own change: it closed `a`.
    const mine = structuredClone(state);
    mine.closed = [
      ...(mine.closed ?? []),
      {
        ...mine.held[0]!,
        closed: { at: at(3).toISOString(), reasonId: "feature_decision_not_rule" },
      },
    ];
    mine.held = [];
    await writeCycleState(root, base, mine, at(3));
    const after = await readInstructionCaptureState(root);
    expect(after.held.map((entry) => entry.captureId)).toEqual([item("b").captureId]);
    expect((after.closed ?? []).map((entry) => entry.captureId)).toEqual([item("a").captureId]);
    expect(after.held[0]).toMatchObject({
      reopenedAt: at(3).toISOString(),
      capturedAt: at(1).toISOString(),
    });
    expect(after.held[0]).not.toHaveProperty("closed");
  });

  it("keeps an item dismissed while a cycle ran, instead of holding it again", async () => {
    const { root, state } = await setup();
    const base = structuredClone(state);
    expect(await dismissHeldCapture(root, item("a").captureId, at(3))).toBe(true);
    const mine = { ...structuredClone(state), lastCycleAt: at(3).toISOString() };
    await writeCycleState(root, base, mine, at(3));
    const after = await readInstructionCaptureState(root);
    expect(after.held).toEqual([]);
    expect(after.lastCycleAt).toBe(at(3).toISOString());
    expect((after.closed ?? []).map((entry) => entry.captureId)).toEqual([item("b").captureId]);
  });

  it("writes the cycle's state as it is when nothing was edited meanwhile", async () => {
    const { root, state } = await setup();
    const mine = { ...structuredClone(state), held: [...state.held, item("c")] };
    await writeCycleState(root, structuredClone(state), mine, at(3));
    expect((await readInstructionCaptureState(root)).held.map((entry) => entry.title)).toEqual([
      "Item a",
      "Item c",
    ]);
  });

  it("counts a reopened item's 30 days from its reopening", async () => {
    const reopened = item("d", { reopenedAt: at(20).toISOString() });
    const kept = compactInstructionCaptureState(
      {
        ...(await readInstructionCaptureState(await setup().then((s) => s.root))),
        held: [reopened, item("e")],
      },
      new Date(Date.UTC(2027, 0, 5)),
    );
    // 35 days after capture: the reopened item stays, the other is past its 30 days.
    expect(kept.held.map((entry) => entry.title)).toEqual(["Item d"]);
  });
});
