#!/usr/bin/env node

import { openTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { consumeTerminalRuntimeLaunchReceipt } from "./terminal-runtime-launch-receipt.js";
import { verifyTerminalHookRuntimeArtifact } from "@lervo/repository-knowledge";

import { fileURLToPath } from "node:url";

import { runCheckSlotCommand } from "./check-slot-command.js";
import { runKnowledgeBootstrap } from "./knowledge-bootstrap.js";
import { runTerminalHookCommand } from "./terminal-hook-command.js";
import { createTerminalStageObservation } from "./terminal-stage-observation.js";
import { inProcessHookDelivery } from "./terminal-hook-delivery.js";
import { prefetchTerminalPromptContext } from "./terminal-compact-context.js";
import { syncCheckoutLervoAfterTurn } from "./checkout-lervo-command.js";
import { settleTerminalTurns } from "./terminal-turn-settlement-worker.js";
import { observeTerminalKnowledgeDeliveries } from "./terminal-knowledge-observation.js";
import { serveTerminalContext, serveTerminalContextLaneProcess } from "./terminal-context-serve.js";
import { TERMINAL_CONTEXT_LANE_FLAG } from "./terminal-context-lanes.js";
import { TERMINAL_CONTEXT_SERVER_MODE } from "./terminal-context-request.js";

if (
  !consumeTerminalRuntimeLaunchReceipt(fileURLToPath(import.meta.url)) &&
  !(await verifyTerminalHookRuntimeArtifact(fileURLToPath(import.meta.url)))
) {
  process.stderr.write("Lervo terminal hook runtime integrity verification failed.\n");
  process.exitCode = 2;
} else if (process.argv[2] === "prefetch-context") {
  // Detached after Stop, it only warms caches: the next prompt computes a missing snapshot itself
  // and reports its own failure there, so a failure here loses no record and costs that prompt time.
  await prefetchTerminalPromptContext(process.cwd()).catch(() => undefined);
  // pli_9e6e6b8f: what the turn wrote into a worktree's copy of an uncommitted .lervo/ reaches the
  // main checkout now, not at the agent's next command; a failure stays in the copy's record, and
  // the next command reports it.
  await syncCheckoutLervoAfterTurn(process.cwd()).catch(() => undefined);
} else if (process.argv[2] === "observe-knowledge") {
  // ADR-0687: records which delivered rules the transcript shows reached the model; a failure
  // leaves them pending, injection stays unknown, and the observer keeps it for the attention
  // report (pli_85ab3e21). The exit status says so to whoever reads it.
  await observeTerminalKnowledgeDeliveries(process.cwd()).catch((error: unknown) => {
    process.stderr.write(`Lervo could not observe knowledge deliveries: ${String(error)}\n`);
    process.exitCode = 1;
  });
} else if (process.argv[2] === "settle-turns") {
  // Schema 12: records the turns that ended without a Stop hook, from their settlement requests.
  // A failure is kept for the attention report as `turn_settlement_failed` (pli_47954897); the exit
  // status says so to whoever reads it.
  await settleTerminalTurns(process.cwd()).catch((error: unknown) => {
    process.stderr.write(`Lervo could not settle ended turns: ${String(error)}\n`);
    process.exitCode = 1;
  });
} else if (process.argv[2] === TERMINAL_CONTEXT_SERVER_MODE) {
  // Started and supervised by the host's knowledge resident (resident-context-socket.md).
  const entry = fileURLToPath(import.meta.url);
  process.env.LERVO_TERMINAL_HOOK_RUNTIME = entry;
  // ADR-0677: the server starts its lanes from this same runtime; the number only names the lane.
  if (process.argv[3] === TERMINAL_CONTEXT_LANE_FLAG)
    await serveTerminalContextLaneProcess(entry, Number(process.argv[4]));
  else await serveTerminalContext(entry);
} else if (process.argv[2] === "check-slots") {
  // ADR-0717: a replaced heavy command takes its host check slot through this same runtime.
  process.exitCode = await runCheckSlotCommand(
    process.argv.slice(3),
    {
      cwd: process.cwd(),
      stdout: (message) => process.stdout.write(message),
      stderr: (message) => process.stderr.write(message),
    },
    ["check-slots"],
  );
} else if (process.argv[2] === "knowledge-bootstrap") {
  // Detached from the first prompt of a checkout without built knowledge; it records its outcome.
  await runKnowledgeBootstrap({ root: process.cwd() });
} else {
  process.env.LERVO_TERMINAL_HOOK_RUNTIME = fileURLToPath(import.meta.url);
  // Read before the hook runs: why the launcher ran it here instead of the context server.
  const delivery = inProcessHookDelivery();
  process.exitCode = await runTerminalHookCommand(
    process.argv.slice(2),
    {
      cwd: process.cwd(),
      stdout: (message) => process.stdout.write(message),
      stderr: (message) => process.stderr.write(message),
      stdin: async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin)
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return Buffer.concat(chunks).toString("utf8");
      },
    },
    {
      openTurnJudgmentAsk,
      createTerminalStageObservation: (digest) =>
        Object.assign(createTerminalStageObservation(digest), { delivery: () => delivery }),
    },
    // A claim's budget counts from this process's start, which includes the launcher's wait for a
    // server, because the provider's claim hook timeout does (ADR-0652).
    process.argv.includes("--claim") ? 0 : undefined,
  );
  // Deadline races cannot cancel every filesystem or child-process handle. Flush the response
  // before ending this short-lived hook process; detached maintenance has its own process.
  process.stdout.write("", () => process.exit(process.exitCode ?? 0));
}
