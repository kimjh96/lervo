import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { dropWritesToClosedPipes } from "../src/core-link-pipes.js";

const pipes = fileURLToPath(new URL("../src/core-link-pipes.ts", import.meta.url));

/**
 * Runs a process that, like the resident core, writes to standard error after its reader went
 * away, then finishes its work. Answers its exit code and whether it finished.
 */
async function writeAfterReaderEnded(handled: boolean) {
  const script = `
    ${
      handled
        ? `const { dropWritesToClosedPipes } = await import(${JSON.stringify(pipes)});
    dropWritesToClosedPipes([process.stdout, process.stderr]);`
        : ""
    }
    await new Promise((resolve) => process.stdin.once("data", resolve));
    for (let i = 0; i < 64; i++) process.stderr.write("core_link_turn_usage_dropped 1\\n");
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.stdout.write("finished");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  // The session host's end of standard error closes first, as when it dies.
  child.stderr.destroy();
  child.stdin.end("go\n");
  const [code] = (await once(child, "exit")) as [number | null];
  return { code, finished: output === "finished" };
}

describe("the resident process's streams once the session host is gone", () => {
  it("keeps working after a write to a standard error nobody reads", async () => {
    expect(await writeAfterReaderEnded(true)).toEqual({ code: 0, finished: true });
    // Unhandled, the same write ends the process before it finishes its work.
    expect(await writeAfterReaderEnded(false)).toMatchObject({ finished: false });
  });

  it("still ends the process on any other stream error", () => {
    const stream = new EventEmitter();
    dropWritesToClosedPipes([stream as never]);
    const broken = Object.assign(new Error("bad file descriptor"), { code: "EBADF" });
    expect(() => stream.emit("error", broken)).toThrow(broken);
    const closed = Object.assign(new Error("broken pipe"), { code: "EPIPE" });
    expect(stream.emit("error", closed)).toBe(true);
  });
});
