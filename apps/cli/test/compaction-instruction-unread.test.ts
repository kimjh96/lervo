// ADR-1073: a compaction is never held for its instruction, however reading its agent goes wrong.
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";

const lookUpSessionAgent = vi.hoisted(() => vi.fn());
vi.mock("../src/session-agent.js", async (actual) => ({
  ...(await actual<typeof import("../src/session-agent.js")>()),
  lookUpSessionAgent,
}));
const { answerPreCompact } = await import("../src/terminal-checkpoint-hook.js");

it.each([
  ["fails", () => Promise.reject(new Error("no records"))],
  ["never ends", () => new Promise(() => undefined)],
])("answers nothing when reading the agent %s", async (_name, read) => {
  lookUpSessionAgent.mockImplementation(read);
  const stdout = vi.fn();
  const io = { cwd: tmpdir(), stdout, stderr: () => undefined };
  const input = { event: "PreCompact", providerSessionId: "s", trigger: "auto" } as const;
  expect(await answerPreCompact(io, "claude", input, performance.now())).toBe(0);
  expect(stdout.mock.calls).toEqual([[""]]);
});
