import { execFile } from "@lervo/bounded-process";
import { expect, it, vi } from "vitest";

import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import { delegationTrackedAtHead } from "../src/delegation-writer.js";

vi.mock("@lervo/bounded-process", () => ({ execFile: vi.fn() }));

type Answer = (error: Error | null, output?: { stdout: string }) => void;
const git = (...answer: Parameters<Answer>) =>
  vi
    .mocked(execFile)
    .mockImplementationOnce(((_file: string, _args: string[], _options: object, done: Answer) =>
      done(...answer)) as unknown as typeof execFile);

it("reads whether HEAD tracks the delegation, and an unreadable history as not", async () => {
  git(null, { stdout: `${CONVERGENCE_DELEGATION_PATH}\n` });
  await expect(delegationTrackedAtHead("/repository")).resolves.toBe(true);
  git(null, { stdout: "" });
  await expect(delegationTrackedAtHead("/repository")).resolves.toBe(false);
  git(Object.assign(new Error("not a valid object name HEAD"), { code: 128, killed: false }));
  await expect(delegationTrackedAtHead("/repository")).resolves.toBe(false);
});

it("bounds the look, and says that one stopped at the bound is unknown", async () => {
  const stopped = Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM" });
  git(stopped);
  await expect(delegationTrackedAtHead("/repository")).rejects.toBe(stopped);
  expect(vi.mocked(execFile).mock.lastCall?.[2]).toMatchObject({ timeout: 10_000 });
});
