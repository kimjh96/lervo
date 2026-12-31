import { rmSync } from "node:fs";
import { chmod, mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

import { messageText } from "@lervo/message-catalog";
import {
  hostInProcessCheckSlotPorts,
  type InProcessCheckSlotPorts,
  underHostCheckSlot,
} from "@lervo/node-work-admission";
import {
  ENCLOSING_KNOWLEDGE_TRANSACTION_VARIABLE,
  formatEnclosingKnowledgeTransaction,
  ownKnowledgeMaterializationTransaction,
} from "@lervo/repository-knowledge";
import { runVerificationSuite } from "@lervo/verification";

import { suiteJudgedOutsideTheBand } from "./suite-outside-the-band.js";
import { toolEnvironment, type ToolEnvironmentDetection } from "./tool-environment.js";
import { abandonUnpaidWorkOnUpgrade, type UpgradePreemptionSource } from "./upgrade-preemption.js";

/**
 * The environment verification commands run in: the owner's login-shell PATH (ADR-0536). Under the
 * service manager's minimal PATH a suite's own tools, such as `pnpm` for the isolated workspace,
 * were missing and every canonical integration failed. A suite's `lervo` is the CLI this process
 * runs (ADR-0655), never whichever `lervo` comes first on that PATH, such as a stale link a version
 * manager's directory holds. A PATH the interactive login shell did not give may lack a suite's
 * tool, which then fails as if the environment were wrong, so that is reported (ADR-1182).
 */
export async function verificationEnvironment(
  detect?: ToolEnvironmentDetection,
  cliEntry: string | undefined = process.env.LERVO_CLI_ENTRY,
  report: InProcessCheckSlotPorts["report"] = hostInProcessCheckSlotPorts().report,
): Promise<NodeJS.ProcessEnv> {
  const { environment, detected, incomplete } = await toolEnvironment(detect);
  if (incomplete !== null)
    report(
      messageText("verification.pathIncomplete", {
        reason: incomplete,
        source: detected ? "login" : "service",
      }),
    );
  const shim = await runningCliDirectory(cliEntry);
  if (shim === null) return environment;
  return {
    ...environment,
    PATH: environment.PATH === undefined ? shim : `${shim}${delimiter}${environment.PATH}`,
  };
}

const shims = new Map<string, Promise<string | null>>();

/** Quotes a path for a POSIX shell script. */
function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * A private directory holding `lervo`, a script that runs the CLI entry this process was started
 * from with this Node. Made once per process and removed when it exits; null without a usable
 * entry or on Windows, where the PATH lookup stands.
 */
function runningCliDirectory(cliEntry: string | undefined): Promise<string | null> {
  if (cliEntry === undefined || !isAbsolute(cliEntry) || process.platform === "win32")
    return Promise.resolve(null);
  const known = shims.get(cliEntry);
  if (known !== undefined) return known;
  const made = (async () => {
    if (!(await stat(cliEntry).catch(() => null))?.isFile()) return null;
    const directory = await mkdtemp(join(tmpdir(), "lervo-cli-"));
    process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
    const script = join(directory, "lervo");
    await writeFile(
      script,
      `#!/bin/sh\nexec ${shellQuoted(process.execPath)} ${shellQuoted(cliEntry)} "$@"\n`,
      { mode: 0o700 },
    );
    await chmod(script, 0o700);
    return directory;
  })().catch(() => null);
  shims.set(cliEntry, made);
  return made;
}

/**
 * An effect is verified inside its own open transaction, so a suite command such as `lervo
 * knowledge lint` must know it runs there. Without this it waited for the transaction, which waited
 * for the suite, until the command timed out and the effect was rolled back.
 */
async function enclosingTransactionVariables(
  repositoryRoot: string,
): Promise<Record<string, string>> {
  const transaction = await ownKnowledgeMaterializationTransaction({ repositoryRoot });
  return transaction === null
    ? {}
    : {
        [ENCLOSING_KNOWLEDGE_TRANSACTION_VARIABLE]:
          formatEnclosingKnowledgeTransaction(transaction),
      };
}

/**
 * The one way convergence runs a verification suite: always with the environment above, and while
 * this process holds one of the host's check slots (ADR-0793). Every convergence suite runs under
 * the resident's service manager, and a call that forgot the environment failed every canonical
 * integration on `spawnSync pnpm ENOENT` (2026-11-23). A suite such as `turbo run typecheck lint
 * test build` starts many workers; run beside the sessions' slotted checks it timed out under a
 * load of 20 to 40 and failed the repository's gate (pli_fb488c50).
 *
 * The wait for a slot yields to a waiting upgrade, as a background provider call does (ADR-0587):
 * the resident waits while it holds the host's full-cycle admission, and the cycle signal never
 * aborts for an upgrade. A yielded wait rejects with `knowledge_capacity_unavailable`, so the stage
 * waits for admission and runs again in a later cycle. Once admitted, the suite runs to its end,
 * under the same slot also when it is judged once more outside the background band (ADR-1151).
 */
export async function runConvergenceVerificationSuite(
  input: Parameters<typeof runVerificationSuite>[0],
  environment: NodeJS.ProcessEnv,
  upgrade: UpgradePreemptionSource,
  slots: InProcessCheckSlotPorts = hostInProcessCheckSlotPorts(),
): ReturnType<typeof runVerificationSuite> {
  const yielded = new AbortController();
  const watch = abandonUnpaidWorkOnUpgrade(upgrade, (reason) => yielded.abort(reason));
  let watching = true;
  const stopWatching = async () => {
    if (!watching) return;
    watching = false;
    await watch();
  };
  const signal =
    input.signal === undefined ? yielded.signal : AbortSignal.any([input.signal, yielded.signal]);
  try {
    return await underHostCheckSlot(
      async () => {
        await stopWatching();
        const runnerVariables = await enclosingTransactionVariables(input.repositoryRoot);
        return suiteJudgedOutsideTheBand(
          input,
          { environment, runnerVariables },
          { run: runVerificationSuite, report: slots.report, platform: process.platform },
        );
      },
      signal,
      slots,
    );
  } finally {
    await stopWatching();
  }
}
