// What the knowledge store command tests share: a command's input and output, and a Git that cannot
// search. The repository and its store come from the runtime package's fixture.
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { CliIo } from "../src/types.js";

export {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandRepository,
} from "../../../packages/repository-knowledge-runtime/test/rule-store-fixture.js";

export function storeCommandIo(root: string, stdin = "") {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const value: CliIo = {
    cwd: root,
    stdin: async () => stdin,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  };
  return { value, stdout, stderr };
}

/**
 * Runs `work` where `git grep` ends 128 and the rest of Git works, as in a partial clone that
 * cannot reach its remote.
 */
export async function whileGitCannotSearch<T>(roots: string[], work: () => Promise<T>): Promise<T> {
  const bin = await mkdtemp(resolve(tmpdir(), "lervo-git-without-grep-"));
  roots.push(bin);
  const { stdout } = await promisify(execFile)("/usr/bin/which", ["git"]);
  await writeFile(
    resolve(bin, "git"),
    `#!/bin/sh\nfor word in "$@"; do [ "$word" = grep ] && exit 128; done\nexec "${stdout.trim()}" "$@"\n`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    return await work();
  } finally {
    process.env.PATH = path;
  }
}
