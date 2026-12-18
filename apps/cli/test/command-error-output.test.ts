import { describe, expect, it } from "vitest";

import { CommandFailure, writeCommandError } from "../src/command-error-output.js";
import type { CliIo } from "../src/types.js";

function capture(): { io: CliIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    cwd: process.cwd(),
    stdout: (text) => {
      stdout.push(text);
    },
    stderr: (text) => {
      stderr.push(text);
    },
  };
  return { io, stdout, stderr };
}

describe("writeCommandError text output (pli_d5ca9411)", () => {
  it("leads with the failure's own code, before any prefix", () => {
    const output = capture();
    writeCommandError(output.io, new CommandFailure("work_not_found", "No such work."), {
      json: false,
      prefix: "Work failed: ",
    });
    expect(output.stderr.join("")).toBe("work_not_found: Work failed: No such work.\n");
    expect(output.stdout).toEqual([]);
  });

  it("prints a failure without a code as its message alone, inventing none", () => {
    const output = capture();
    writeCommandError(output.io, new Error("Something broke."), { json: false });
    writeCommandError(output.io, "plain text", { json: false });
    expect(output.stderr.join("")).toBe("Something broke.\nplain text\n");
  });

  it("does not repeat a code the message already starts with", () => {
    const output = capture();
    const system = Object.assign(new Error("ENOENT: no such file or directory, open 'x'"), {
      code: "ENOENT",
    });
    writeCommandError(output.io, system, { json: false });
    expect(output.stderr.join("")).toBe("ENOENT: no such file or directory, open 'x'\n");
  });

  it("keeps the JSON envelope on stdout and stderr empty", () => {
    const output = capture();
    writeCommandError(output.io, new CommandFailure("work_not_found", "No such work."), {
      json: true,
    });
    expect(output.stderr).toEqual([]);
    expect(JSON.parse(output.stdout.join(""))).toMatchObject({
      status: "failed",
      error: { code: "work_not_found", message: "No such work." },
    });
  });
});
