import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { execFile, stoppedAtLimit } from "../src/index.js";

// Real child processes: what is lost here is lost between Node's timers and its pipes.
const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** The environment that names the file a script marks as its last command. */
async function marking(): Promise<{ env: NodeJS.ProcessEnv; marked: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-exec-file-"));
  roots.push(root);
  const marked = resolve(root, "marked");
  return { env: { ...process.env, MARKED: marked }, marked };
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Blocks this process, as a long synchronous step does, until the child answered and ended. */
function blockUntilEnded(marked: string): void {
  const end = performance.now() + 20_000;
  while (!existsSync(marked) && performance.now() < end) sleep(10);
  expect(existsSync(marked)).toBe(true);
  // The mark is the script's last command; this leaves it time to exit, and passes the limit.
  sleep(300);
}

describe("a time limit that passes while this process is blocked", () => {
  it("keeps the answer in the promise form", async () => {
    const { env, marked } = await marking();
    const answer = execute("/bin/sh", ["-c", 'echo kept; : > "$MARKED"'], { timeout: 200, env });
    blockUntilEnded(marked);
    expect(await answer).toEqual({ stdout: "kept\n", stderr: "" });
  });

  it("keeps the answer in the callback form, as bytes when asked", async () => {
    const { env, marked } = await marking();
    const answer = new Promise((settle) => {
      execFile(
        "/bin/sh",
        ["-c", 'echo kept; : > "$MARKED"'],
        { timeout: 200, env, encoding: "buffer" },
        (error, stdout) => settle({ error, stdout }),
      );
    });
    blockUntilEnded(marked);
    expect(await answer).toEqual({ error: null, stdout: Buffer.from("kept\n") });
  });

  it("keeps the process's own failure", async () => {
    const { env, marked } = await marking();
    const answer = execute("/bin/sh", ["-c", 'echo no >&2; : > "$MARKED"; exit 3'], {
      timeout: 200,
      env,
    });
    const settled = answer.catch((error: unknown) => error);
    blockUntilEnded(marked);
    expect(await settled).toMatchObject({ code: 3, stderr: "no\n" });
  });

  it("never returns output it had to cut as an answer", async () => {
    // The shell ends at once, but a process it started keeps the output open.
    const { env, marked } = await marking();
    const answer = execute("/bin/sh", ["-c", 'sleep 5 & echo partial; : > "$MARKED"'], {
      timeout: 200,
      env,
    });
    const settled = answer.catch((error: unknown) => error);
    blockUntilEnded(marked);
    expect(await settled).toMatchObject({
      killed: true,
      message: "/bin/sh output was cut at its limit",
      stdout: "partial\n",
    });
  });

  it("does not wait for a process that keeps only the error output open", async () => {
    const { env, marked } = await marking();
    const answer = execute("/bin/sh", ["-c", 'sleep 20 >/dev/null & echo true; : > "$MARKED"'], {
      timeout: 200,
      env,
    });
    const settled = answer.catch((error: unknown) => error);
    blockUntilEnded(marked);
    expect(await settled).toMatchObject({ killed: true });
  }, 15_000);
});

describe("a process this one was too busy to read", () => {
  /** More than a pipe holds, so the process waits until it is read. */
  const LONG = 1_000_000;
  const long = ["-e", `process.stdout.write("x".repeat(${LONG}))`];

  it("is given the time again and gives its whole answer", async () => {
    const answer = execute(process.execPath, long, { timeout: 2_000, maxBuffer: 2 * LONG });
    // The first piece is there, and then nothing is read until the limit passed.
    sleep(2_500);
    expect((await answer).stdout).toHaveLength(LONG);
  }, 15_000);

  it("is stopped when it is still running after that, and says what it was given", async () => {
    const settled = execute("/bin/sleep", ["30"], { timeout: 500 }).catch(
      (error: unknown) => error,
    );
    const began = performance.now();
    sleep(5_000);
    const error = await settled;
    expect(error).toMatchObject({ killed: true, signal: "SIGTERM" });
    // At most the limit once more, however long this process was busy.
    expect(stoppedAtLimit(error)).toEqual({ limitMs: 500, grantedMs: 500 });
    expect(performance.now() - began).toBeGreaterThanOrEqual(5_500);
  }, 15_000);

  it("is given nothing when this process could read all along", async () => {
    const error = await execute("/bin/sleep", ["30"], { timeout: 2_000 }).catch(
      (failure: unknown) => failure,
    );
    expect(stoppedAtLimit(error)).toEqual({ limitMs: 2_000, grantedMs: 0 });
  }, 15_000);

  it("names no limit for a process that failed by itself", async () => {
    const error = await execute("/bin/sh", ["-c", "exit 3"], { timeout: 5_000 }).catch(
      (failure: unknown) => failure,
    );
    expect(error).toMatchObject({ code: 3 });
    expect(stoppedAtLimit(error)).toBeNull();
  });
});

describe("the timers of a call that ended", () => {
  // Only the clock is fake: the processes are real, and `getTimerCount` sees every timer left.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  it("leaves no limit timer after an answer within the limit", async () => {
    const answer = execute("/bin/echo", ["said"], { timeout: 60_000 });
    expect(vi.getTimerCount()).toBe(1);
    expect((await answer).stdout).toBe("said\n");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no cut timer after a stopped process ended", async () => {
    const answer = execute("/bin/sleep", ["30"], { timeout: 60_000 });
    const settled = answer.catch((error: unknown) => error);
    vi.advanceTimersByTime(60_000);
    expect(vi.getTimerCount()).toBe(1);
    expect(await settled).toMatchObject({ killed: true, signal: "SIGTERM" });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the rest of execFile", () => {
  it("stops a process that is still running at the limit, with the signal asked for", async () => {
    await expect(execute("/bin/sleep", ["30"], { timeout: 100 })).rejects.toMatchObject({
      killed: true,
      signal: "SIGTERM",
    });
    await expect(
      execute("/bin/sleep", ["30"], { timeout: 100, killSignal: "SIGKILL" }),
    ).rejects.toMatchObject({ killed: true, signal: "SIGKILL" });
  });

  it("takes the arguments, the options, and the callback as optional", async () => {
    expect((await execute("/bin/pwd", { cwd: "/" })).stdout).toBe("/\n");
    expect((await execute("/bin/echo")).stdout).toBe("\n");
    const said = await new Promise((settle) => {
      execFile("/bin/echo", ["said"], (_error, stdout) => settle(stdout));
    });
    expect(said).toBe("said\n");
  });

  it("gives the child of the promise form, so a caller can write its input", async () => {
    const answer = execute("/bin/cat", [], { timeout: 5_000 });
    answer.child.stdin?.end("written");
    expect((await answer).stdout).toBe("written");
  });

  it("passes on a caller's abort and a program that does not exist", async () => {
    const abort = new AbortController();
    const stopped = execute("/bin/sleep", ["30"], { timeout: 5_000, signal: abort.signal });
    abort.abort();
    await expect(stopped).rejects.toMatchObject({ name: "AbortError" });
    await expect(execute("/no/such/program", [], { timeout: 5_000 })).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
