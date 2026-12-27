import { withProcessCostScope } from "@lervo/repository-knowledge";
import { expect, it, vi } from "vitest";

import type { TerminalContextKind } from "../src/terminal-context-request.js";

const pause = (milliseconds: number) => new Promise<void>((done) => setTimeout(done, milliseconds));

// The stand-in hook runs one named step, and with `early` answers inside it and records after.
let early = false;
vi.mock("../src/terminal-hook-command.js", () => ({
  runTerminalHookCommand: vi.fn(async (_args: string[], io: { answer?: (m: string) => void }) => {
    await withProcessCostScope("rules", async () => {
      await pause(20);
      if (early) io.answer?.("{}\n");
      if (early) await pause(60);
    });
    if (early) await withProcessCostScope("record", () => pause(20));
    return 0;
  }),
}));

const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");

const request = (kind: TerminalContextKind) => ({
  version: 1 as const,
  kind,
  runtime: `sha256:${"a".repeat(64)}`,
  cwd: "/work",
  args: ["--provider", "claude", "--contract", "2", "--knowledge"],
  environment: {} as never,
  elapsed: 0,
  input: "{}",
});

it("says where a finished tool hook's run went", async () => {
  early = false;
  const { stages } = await runServedTerminalHook(request("tool"));
  expect(stages).toMatchObject({
    handler: "knowledge",
    steps: { rules: [1, expect.any(Number), expect.any(Number)] },
  });
  expect(stages!.steps.rules![1]).toBeGreaterThanOrEqual(19_000);
  expect(stages!.runMicroseconds).toBeGreaterThanOrEqual(stages!.namedMicroseconds);
});

it("reads an early answer's steps as it goes out: the open one counts, the later records do not", async () => {
  early = true;
  const answer = await runServedTerminalHook(request("tool"));
  expect(await answer.drain?.()).toBe(true);
  expect(Object.keys(answer.stages!.steps)).toEqual(["rules"]);
  expect(answer.stages!.steps.rules![0]).toBe(1);
  expect(answer.stages!.steps.rules![1]).toBeGreaterThanOrEqual(19_000);
  // The step went on for 60 ms after the answer, which the provider did not wait for.
  expect(answer.stages!.steps.rules![1]).toBeLessThan(60_000);
});

it("measures no other kind, which has no target", async () => {
  early = false;
  for (const kind of ["prompt", "stop"] as const)
    expect(await runServedTerminalHook(request(kind))).not.toHaveProperty("stages");
});
