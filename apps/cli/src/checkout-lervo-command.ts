// Keeps a conversation worktree's copy of an uncommitted `.lervo/` and its main checkout one source
// around each `lervo` command run in it, and says on standard error what it could not share.
import { resolve } from "node:path";

import {
  readCheckoutLervoRecord,
  syncCheckoutLervo,
  type CheckoutLervoSync,
} from "./checkout-lervo-sync.js";
import { resolveTerminalRepositoryRoot } from "./terminal-repository-root.js";

/** The worktree around `cwd` that carries a copy, with its main checkout; null for any other. */
async function copiedCheckout(
  cwd: string,
): Promise<{ workspacePath: string; repositoryRoot: string } | null> {
  const workspacePath = await resolveTerminalRepositoryRoot(cwd).catch(() => null);
  if (workspacePath === null) return null;
  const record = await readCheckoutLervoRecord(workspacePath);
  return record === null ? null : { workspacePath, repositoryRoot: record.repositoryRoot };
}

function reportSync(sync: CheckoutLervoSync, warn: (line: string) => void): void {
  const { repositoryRoot } = sync;
  if (sync.earlierFailure !== null)
    warn(
      `checkout_lervo_sync_failed: Lervo could not share this worktree's .lervo/ with ${repositoryRoot} at ${sync.earlierFailure.at}: ${sync.earlierFailure.message} It shared it again now.\n`,
    );
  if (sync.toRepository.length > 0)
    warn(
      `Lervo shared ${sync.toRepository.length} .lervo/ file(s) from this worktree with ${repositoryRoot}: ${sync.toRepository.join(", ")}. The earlier bytes are in ${resolve(repositoryRoot, ".lervo/state/checkout-lervo/previous")}.\n`,
    );
  for (const path of sync.conflicts)
    warn(
      `checkout_lervo_conflict: Lervo could not share ${path} between this worktree and ${repositoryRoot}: both changed it since they last matched. Make one match the other, and Lervo shares it at the next command.\n`,
    );
}

async function syncAround(cwd: string, warn: (line: string) => void): Promise<void> {
  const checkout = await copiedCheckout(cwd).catch(() => null);
  if (checkout === null) return;
  try {
    reportSync(await syncCheckoutLervo(checkout.repositoryRoot, checkout.workspacePath), warn);
  } catch (error) {
    warn(
      `checkout_lervo_sync_failed: Lervo could not share this worktree's .lervo/ with ${checkout.repositoryRoot}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
}

/**
 * Runs a command with the worktree's `.lervo/` brought to the main checkout's before it, so the
 * command reads what the project holds now, and shared after it, so what the command wrote
 * reaches the main checkout. Anywhere else it runs the command alone.
 */
export async function runWithCheckoutLervoShared(
  cwd: string,
  warn: (line: string) => void,
  run: () => Promise<number>,
): Promise<number> {
  await syncAround(cwd, warn);
  try {
    return await run();
  } finally {
    await syncAround(cwd, warn);
  }
}

/** The same sync after a turn ends, detached from the hook; a failure stays in the record. */
export async function syncCheckoutLervoAfterTurn(cwd: string): Promise<void> {
  const checkout = await copiedCheckout(cwd);
  if (checkout !== null) await syncCheckoutLervo(checkout.repositoryRoot, checkout.workspacePath);
}
