import { readdir, readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { describe, expect, it } from "vitest";

import {
  CommandFailure,
  CommandUsageError,
  withheldFailure,
  writeCommandError,
} from "../src/command-error-output.js";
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

  it("names a failure without a code by the command's own code, or command_failed", () => {
    const output = capture();
    writeCommandError(output.io, new Error("Something broke."), { json: false });
    writeCommandError(output.io, "plain text", { fallbackCode: "trace_failed" });
    writeCommandError(output.io, new CommandFailure("work_not_found", "No such work."), {
      fallbackCode: "work_failed",
    });
    expect(output.stderr.join("")).toBe(
      "command_failed: Something broke.\ntrace_failed: plain text\nwork_not_found: No such work.\n",
    );
  });

  it("says what is told beside a failure after it, and before the usage", () => {
    const beside = { usage: "Usage:\n  lervo thing", warnings: ["words_left: Some stayed."] };
    const text = capture();
    writeCommandError(text.io, new CommandUsageError("--root is required."), beside);
    expect(text.stderr.join("")).toBe(
      "command_arguments_invalid: --root is required.\nwords_left: Some stayed.\nUsage:\n  lervo thing\n",
    );
    const json = capture();
    writeCommandError(json.io, new Error("Something broke."), { ...beside, json: true });
    expect(JSON.parse(json.stdout.join(""))).toMatchObject({ warnings: beside.warnings });
    const alone = capture();
    writeCommandError(alone.io, new Error("Something broke."), { json: true, warnings: [] });
    expect(JSON.parse(alone.stdout.join(""))).not.toHaveProperty("warnings");
  });

  it("keeps the usage from every failure but a wrong command line (pli_fc301b18)", () => {
    const usage = "Usage:\n  lervo thing";
    const written = (error: unknown) => {
      const output = capture();
      writeCommandError(output.io, error, { usage });
      return output.stderr.join("");
    };
    expect(written(new CommandFailure("coordination_busy", "Another process holds it."))).toBe(
      "coordination_busy: Another process holds it.\n",
    );
    expect(written(new Error("Something broke."))).toBe("command_failed: Something broke.\n");
    expect(written(new CommandUsageError("--root is required."))).toBe(
      `command_arguments_invalid: --root is required.\n${usage}\n`,
    );
    expect(written(new CommandUsageError("Pass --write.", { code: "write_required" }))).toBe(
      `write_required: Pass --write.\n${usage}\n`,
    );
    const parsed = (() => {
      try {
        return parseArgs({ args: ["--unknown"], options: {}, strict: true });
      } catch (error) {
        return error;
      }
    })();
    expect(written(parsed)).toMatch(
      /^ERR_PARSE_ARGS_UNKNOWN_OPTION: .+\nUsage:\n {2}lervo thing\n$/su,
    );
  });

  it("does not repeat a code the message already starts with", () => {
    const output = capture();
    const system = Object.assign(new Error("ENOENT: no such file or directory, open 'x'"), {
      code: "ENOENT",
    });
    writeCommandError(output.io, system, { json: false });
    writeCommandError(output.io, system, { prefix: "Read failed: " });
    expect(output.stderr.join("")).toBe(
      "ENOENT: no such file or directory, open 'x'\n" +
        "ENOENT: Read failed: no such file or directory, open 'x'\n",
    );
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

it("leaves no command that writes its own message and usage", async () => {
  const source = new URL("../src/", import.meta.url);
  const own: string[] = [];
  for (const file of await readdir(source)) {
    if (!file.endsWith(".ts") || file === "command-error-output.ts") continue;
    const text = await readFile(new URL(file, source), "utf8");
    // A message and a usage text in one template written to stderr.
    if (/stderr\(\s*`[^`]*\$\{[^`]*\\n\$\{\w*[uU]sage/u.test(text)) own.push(file);
  }
  expect(own).toEqual([]);
});

describe("withheldFailure (ADR-1032)", () => {
  const written = (error: unknown) => {
    const output = capture();
    writeCommandError(output.io, withheldFailure(error, "state_unreadable", "Not read."), {
      usage: "Usage: lervo x",
    });
    return output.stderr.join("");
  };

  it.each([
    ["Lervo's own code", new CommandFailure("source_changed", "/private"), "source_changed"],
    ["Node's code", Object.assign(new Error("/private"), { code: "ENOENT" }), "ENOENT"],
    ["no code", new Error("/private"), "state_unreadable"],
    ["a code that holds a path", { code: "/private/source" }, "state_unreadable"],
    ["a value that is no error", null, "state_unreadable"],
  ])("writes %s with the fixed sentence only", (_, error, code) => {
    expect(written(error)).toBe(`${code}: Not read.\n`);
  });

  it("keeps the words and the usage of a wrong command line", () => {
    expect(written(new CommandUsageError("Name one."))).toBe(
      "command_arguments_invalid: Name one.\nUsage: lervo x\n",
    );
  });
});
