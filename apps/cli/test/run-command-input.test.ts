import { describe, expect, it } from "vitest";
import { runCli } from "../src/main.js";
import type { ManagedRunRequest } from "../src/managed-run.js";
import { runUsage } from "../src/run-command.js";

describe("managed command request transport", () => {
  it("passes private standard input and every explicit path to managed execution", async () => {
    let request: ManagedRunRequest | undefined;
    const key = `sha256:${"a".repeat(64)}`;
    await runCli(
      [
        "run",
        "--provider",
        "codex",
        "--path",
        "src/a.ts",
        "--path",
        "src/b.ts",
        "--verification",
        "project.default",
        "--execution-key",
        key,
        "--stdin",
        "--json",
      ],
      {
        cwd: process.cwd(),
        stdout: () => undefined,
        stderr: () => undefined,
        stdin: async () => "Private request with $(literal) syntax.\n",
      },
      {
        executeManagedRun: async (input) => {
          request = input;
          throw new Error("fixture stop");
        },
      },
    );
    expect(request).toMatchObject({
      executionKey: key,
      expectedPaths: ["src/a.ts", "src/b.ts"],
      instructions: "Private request with $(literal) syntax.",
    });
    expect(request?.expectedPath).toBeUndefined();
  });

  const refusedStdin =
    "command_arguments_invalid: --stdin requires available standard input and no positional request.\n";
  it.each([
    ["ambiguous", refusedStdin, true],
    ["unavailable", refusedStdin, true],
    [
      "oversized",
      "managed_request_unreadable: Could not read the managed task request from standard input. The managed task request is too large.\n",
      false,
    ],
  ])("rejects %s input before execution, its code first", async (kind, line, usageFollows) => {
    let invoked = false;
    let stderr = "";
    const result = await runCli(
      [
        "run",
        "--provider",
        "codex",
        "--path",
        "src/a.ts",
        "--verification",
        "project.default",
        "--stdin",
        ...(kind === "ambiguous" ? ["extra request"] : []),
      ],
      {
        cwd: process.cwd(),
        stdout: () => undefined,
        stderr: (message) => {
          stderr += message;
        },
        ...(kind === "unavailable" ? {} : { stdin: async () => "a".repeat(131073) }),
      },
      {
        executeManagedRun: async () => {
          invoked = true;
          throw new Error("must not execute");
        },
      },
    );
    expect(result).toBe(1);
    expect(invoked).toBe(false);
    expect(stderr).toBe(usageFollows ? `${line}${runUsage.trimEnd()}\n` : line);
  });

  it("refuses another option beside a supervised invocation, its code first", async () => {
    let stderr = "";
    const result = await runCli(["run", "--supervised-stdin", "--provider", "codex"], {
      cwd: process.cwd(),
      stdout: () => undefined,
      stderr: (message) => {
        stderr += message;
      },
    });
    expect(result).toBe(1);
    expect(stderr).toBe(
      `command_arguments_invalid: A supervised invocation accepts only --root and --json.\n${runUsage.trimEnd()}\n`,
    );
  });
});
