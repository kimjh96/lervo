// ADR-0717: what a shell does with the replaced command. A wait that gave up or a signal stops the
// original and ends the command with its status; any other failure of the slot step, such as a runtime an upgrade pruned, runs it with a
// line saying it has no slot. Each shell runs one short command; no heavy process starts.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { heavyCheckRewrite } from "../src/heavy-check-rewrite.js";

let directory = "";
let runtime = "";
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "lervo-check-slot-shell-"));
  runtime = join(directory, "runtime.mjs");
  // Stands for the hook runtime's slot step: it exits with the status the test names.
  await writeFile(runtime, "process.exit(Number(process.env.SLOT_STATUS));\n");
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function replaced(entry: string): string {
  const rewrite = heavyCheckRewrite({
    command: "pnpm test --filter nothing; echo ran",
    timeoutMs: 10_000,
    permissionRefusal: null,
    locateRuntime: () => ({ node: process.execPath, entry }),
  });
  if (rewrite.kind !== "rewrite") throw new Error("not replaced");
  // The original is swapped for a harmless stand-in once the shape is built.
  return rewrite.command.replace("pnpm test --filter nothing; echo ran", "echo ran");
}

const shells = ["/bin/sh", "/bin/bash", "/bin/zsh"].filter((shell) => existsSync(shell));

describe.each(shells)("the replaced command in %s (ADR-0717)", (shell) => {
  const run = (command: string, status: number) =>
    spawnSync(shell, ["-c", command], {
      encoding: "utf8",
      env: { ...process.env, SLOT_STATUS: String(status) },
    });

  it("runs the original once the slot is taken, with no line of its own", () => {
    const result = run(replaced(runtime), 0);
    expect(result.stdout).toBe("ran\n");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it.each([75, 129, 130, 143])(
    "runs nothing when the slot step ends with %i, and ends with that status",
    (status) => {
      const result = run(replaced(runtime), status);
      expect(result.stdout).toBe("");
      // The caller tells a wait that gave up from a signal by this status (Bora, #1485).
      expect(result.status).toBe(status);
    },
  );

  it("runs the original without a slot even when the no-slot line cannot be written", () => {
    // A closed stderr fails the line's printf; the check still runs (Bora, #1485).
    const result = run(`{ ${replaced(runtime)}\n} 2>&-`, 1);
    expect(result.stdout).toBe("ran\n");
    expect(result.status).toBe(0);
  });

  it("runs the original with a no-slot line when the runtime is gone (Bora, pli_0a5f3a82)", () => {
    const result = run(replaced(join(directory, "pruned", "runtime-v2.mjs")), 0);
    expect(result.stdout).toBe("ran\n");
    expect(result.stderr).toContain(
      "Lervo could not take a host check slot (exit 1), so this command runs without a slot.",
    );
    expect(result.status).toBe(0);
  });

  it("runs the original with a no-slot line when the runtime fails its integrity check", () => {
    const result = run(replaced(runtime), 2);
    expect(result.stdout).toBe("ran\n");
    expect(result.stderr).toContain("(exit 2), so this command runs without a slot.");
  });
});
