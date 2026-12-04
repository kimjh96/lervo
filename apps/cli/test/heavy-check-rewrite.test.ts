// ADR-0717: the replaced command for a heavy check, its wait, and where the CLI is found.
import { describe, expect, it } from "vitest";

import {
  checkSlotWaitSeconds,
  findLervoCli,
  heavyCheckRewrite,
} from "../src/heavy-check-rewrite.js";

const cli = "/Users/me/.local/bin/lervo";

describe("the heavy check rewrite (ADR-0717)", () => {
  it("takes a slot first and runs the original command unchanged after it", () => {
    const original = "cd apps/cli && pnpm test 2>&1 | tail -5";
    const rewrite = heavyCheckRewrite({
      command: original,
      timeoutMs: 120_000,
      locateCli: () => cli,
    });
    expect(rewrite).toMatchObject({ kind: "rewrite" });
    if (rewrite.kind !== "rewrite") return;
    expect(rewrite.command).toBe(
      `'${cli}' host check-slots acquire --shell-pid $$ --max-wait-seconds 60 && {\n${original}\n}`,
    );
    expect(rewrite.context).toContain("waits up to 60s");
    expect(rewrite.context).toContain("exits 75 and runs nothing");
  });

  it("quotes a CLI path the shell would split", () => {
    const rewrite = heavyCheckRewrite({
      command: "tsc -p .",
      timeoutMs: null,
      locateCli: () => "/opt/it's here/lervo",
    });
    expect(rewrite.kind === "rewrite" && rewrite.command).toMatch(
      /^'\/opt\/it'\\''s here\/lervo' /u,
    );
  });

  it("leaves light commands, taken slots, and line continuations alone without looking for the CLI", () => {
    const locateCli = () => {
      throw new Error("looked for the CLI");
    };
    for (const command of [
      "git status",
      "lervo host check-slots acquire --shell-pid $$ --max-wait-seconds 5 && pnpm test",
      "pnpm test \\",
    ])
      expect(heavyCheckRewrite({ command, timeoutMs: 1000, locateCli })).toEqual({ kind: "none" });
  });

  it("says a heavy check runs without a slot when no CLI is found", () => {
    expect(
      heavyCheckRewrite({ command: "pnpm build", timeoutMs: 1000, locateCli: () => null }),
    ).toMatchObject({
      kind: "unslotted",
      context: expect.stringContaining("without a host check slot"),
    });
  });

  it("waits half the call's timeout, at least 5 seconds, and 30 minutes without one", () => {
    expect(checkSlotWaitSeconds(120_000)).toBe(60);
    expect(checkSlotWaitSeconds(600_000)).toBe(300);
    expect(checkSlotWaitSeconds(3000)).toBe(5);
    expect(checkSlotWaitSeconds(null)).toBe(1800);
  });

  it("finds the CLI on PATH first, then in ~/.local/bin, skipping relative entries", () => {
    const present = new Set(["/usr/local/bin/lervo", "/home/me/.local/bin/lervo"]);
    const isExecutable = (path: string) => present.has(path);
    expect(
      findLervoCli({
        pathEnvironment: "bin:/usr/bin:/usr/local/bin",
        homeDirectory: "/home/me",
        isExecutable,
      }),
    ).toBe("/usr/local/bin/lervo");
    expect(
      findLervoCli({ pathEnvironment: undefined, homeDirectory: "/home/me", isExecutable }),
    ).toBe("/home/me/.local/bin/lervo");
    expect(
      findLervoCli({ pathEnvironment: "/usr/bin", homeDirectory: "/nobody", isExecutable }),
    ).toBeNull();
  });
});
