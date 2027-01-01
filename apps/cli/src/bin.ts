#!/usr/bin/env node

import { enableCompileCache } from "node:module";
import { fileURLToPath } from "node:url";

import type { CliIo } from "./types.js";
import { enterWaitedCommandBand } from "./waited-command-band.js";
import { runWaitRunnerProcess } from "./work-wait-runner.js";

const argv = process.argv.slice(2);
// Before anything else, because a restart does again what came before it (ADR-1208).
enterWaitedCommandBand(argv);

// pli_6867c925: every command is a new process, and compiling the bundled runtime was about a third
// of a Git-hook gate's time. Node's compile cache keeps that work for the next process; V8 rejects
// an entry whose source differs, so a new release compiles once and no result changes. It is on
// before the runtime loads, so the runtime is imported, not hoisted. NODE_DISABLE_COMPILE_CACHE
// turns it off, and a cache that cannot be written leaves the command as it was.
enableCompileCache();

// pli_0a33418a: the runner of a run wait (ADR-0730) lives up to a day per wait, and no agent types
// its command. It runs here, before the CLI loads, so a wait holds Node and the runner only.
if (argv.length === 3 && argv[0] === "work" && argv[1] === "wait-runner") {
  process.exitCode = await runWaitRunnerProcess(argv[2]!);
} else {
  await runCliEntry();
}

async function runCliEntry(): Promise<void> {
  // pli_a46381fb: the Git hooks' gate has two seconds, so it loads its own part of the runtime.
  const { ensureStartupHostTerminalRuntime, runCli, runWithCheckoutLervoShared } =
    argv[0] === "knowledge" && argv[1] === "gate"
      ? await import("./knowledge-gate-entry.js")
      : await import("./main.js");

  process.env.LERVO_CLI_ENTRY = fileURLToPath(import.meta.url);

  // ADR-0539: through the repository runtime, so the thin entry never bundles the CLI twice.
  await ensureStartupHostTerminalRuntime(process.env.LERVO_CLI_ENTRY, process.argv.slice(2));

  const cliIo: CliIo = {
    cwd: process.cwd(),
    stdout: (message) => process.stdout.write(message),
    stderr: (message) => process.stderr.write(message),
    stdin: async (maximumBytes) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of process.stdin) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.byteLength;
        if (maximumBytes !== undefined && bytes > maximumBytes)
          throw new Error("Standard input exceeds the requested byte limit.");
        chunks.push(buffer);
      }
      return Buffer.concat(chunks).toString("utf8");
    },
  };

  // pli_9e6e6b8f: a conversation worktree's copy of an uncommitted .lervo/ stays one source with
  // its main checkout around every command; anywhere else the command runs alone.
  process.exitCode = await runWithCheckoutLervoShared(process.cwd(), cliIo.stderr, () =>
    runCli(process.argv.slice(2), cliIo),
  );
}
