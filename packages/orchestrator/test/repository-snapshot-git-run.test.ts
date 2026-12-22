import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

import { runSnapshotGit } from "../src/repository-snapshot-git-run.js";

// Real child processes: what is lost here is lost between Node's timers and its pipes.
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An environment whose `git` is this shell script, and the file the script may mark. */
async function gitThat(script: string): Promise<{ env: NodeJS.ProcessEnv; marked: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-git-run-"));
  roots.push(root);
  await writeFile(resolve(root, "git"), `#!/bin/sh\n${script}\n`);
  await chmod(resolve(root, "git"), 0o755);
  const marked = resolve(root, "marked");
  const PATH = `${root}${delimiter}${process.env.PATH ?? ""}`;
  return { env: { ...process.env, PATH, MARKED: marked }, marked };
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Blocks this process, as a long synchronous step does, until Git has answered and ended. */
function blockUntilGitEnded(marked: string): void {
  const end = performance.now() + 20_000;
  while (!existsSync(marked) && performance.now() < end) sleep(10);
  expect(existsSync(marked)).toBe(true);
  // The mark is the script's last command; this leaves it time to exit, and passes the limit.
  sleep(300);
}

it("keeps the answer Git gave while this process was blocked past the limit", async () => {
  const { env, marked } = await gitThat('echo true\n: > "$MARKED"');
  const answer = runSnapshotGit([], { limitMs: 200, maxBuffer: 4096, env });
  blockUntilGitEnded(marked);
  expect(await answer).toBe("true\n");
});

it("stops a Git that is still running at the limit and rejects as killed", async () => {
  const { env } = await gitThat("exec sleep 30");
  await expect(runSnapshotGit([], { limitMs: 100, maxBuffer: 4096, env })).rejects.toMatchObject({
    killed: true,
    signal: "SIGTERM",
  });
});

it("never returns output it had to cut as an answer", async () => {
  // Git ends at once, but a process it started keeps the output open.
  const { env, marked } = await gitThat('sleep 5 &\necho partial\n: > "$MARKED"');
  const answer = runSnapshotGit([], { limitMs: 200, maxBuffer: 4096, env });
  blockUntilGitEnded(marked);
  await expect(answer).rejects.toMatchObject({
    killed: true,
    message: "git output was cut at its limit",
  });
});

it("does not wait for a process that keeps only the error output open", async () => {
  const { env, marked } = await gitThat('sleep 20 >/dev/null &\necho true\n: > "$MARKED"');
  const answer = runSnapshotGit([], { limitMs: 200, maxBuffer: 4096, env });
  blockUntilGitEnded(marked);
  await expect(answer).rejects.toMatchObject({ killed: true });
}, 15_000);

it("stops Git at once when the deadline has already passed", async () => {
  const { env } = await gitThat("exec sleep 30");
  await expect(runSnapshotGit([], { limitMs: 0, maxBuffer: 4096, env })).rejects.toMatchObject({
    killed: true,
  });
});

it("passes on Git's own failure and a caller's abort", async () => {
  const { env } = await gitThat("echo no >&2\nexit 128");
  await expect(runSnapshotGit([], { limitMs: 5_000, maxBuffer: 4096, env })).rejects.toMatchObject({
    code: 128,
    stderr: "no\n",
  });
  const abort = new AbortController();
  const { env: slow } = await gitThat("exec sleep 30");
  const stopped = runSnapshotGit([], {
    limitMs: 5_000,
    maxBuffer: 4096,
    env: slow,
    signal: abort.signal,
  });
  abort.abort();
  await expect(stopped).rejects.toMatchObject({ name: "AbortError" });
});
