// The knowledge pre-tool hook's part in capping heavy checks (ADR-0717): it decides the rewrite
// before any deadline, from the call alone, and every answer that lets the call run carries it.
import { HOOK_NO_ANSWER, type KnowledgeDeliveryReading } from "@lervo/adapter-contract";

import {
  type CheckSlotRuntime,
  type HeavyCheckRewrite,
  heavyCheckRewrite,
} from "./heavy-check-rewrite.js";

/**
 * The hook runtime that answers this call, which takes the slot in the replaced command: the same
 * build as the hook, so it always knows `check-slots`. Null outside the runtime.
 */
function hookRuntime(environment: NodeJS.ProcessEnv): CheckSlotRuntime | null {
  const entry =
    environment.LERVO_TERMINAL_HOOK_RUNTIME ?? process.env.LERVO_TERMINAL_HOOK_RUNTIME ?? "";
  return entry.startsWith("/") ? { node: process.execPath, entry } : null;
}

/**
 * The rewrite for one call: none for a provider without `shellRewrite`, a call that runs no shell
 * command, or a light one. A call the provider's reading cannot read is left as it is.
 */
export function heavyCheckHookRewrite(
  reading: KnowledgeDeliveryReading,
  input: { toolName: string; toolInput: unknown; permissionMode?: string },
  environment: NodeJS.ProcessEnv,
): HeavyCheckRewrite {
  try {
    const rewrite = reading.shellRewrite;
    const call = rewrite?.shellCall(input.toolName, input.toolInput) ?? null;
    if (rewrite === undefined || call === null) return { kind: "none" };
    return heavyCheckRewrite({
      ...call,
      permissionRefusal: rewrite.permissionRefusal(input.permissionMode ?? null),
      locateRuntime: () => hookRuntime(environment),
    });
  } catch {
    return { kind: "none" };
  }
}

/** Between two contexts of one answer. */
const CONTEXT_SEPARATOR = "\n\n";

/**
 * The context the answer carries: the contexts, the rewrite's own line, then the ending; null for
 * none. Its length is what a provider's context limit counts.
 */
function heavyCheckContext(
  rewrite: HeavyCheckRewrite,
  contexts: readonly string[],
  ending: string | null,
): string | null {
  const all = [
    ...contexts,
    ...(rewrite.kind === "none" ? [] : [rewrite.context]),
    ...(ending === null ? [] : [ending]),
  ];
  return all.length === 0 ? null : all.join(CONTEXT_SEPARATOR);
}

/**
 * The characters one more context may take in the answer, within the provider's `limit`, beside the
 * contexts, the rewrite's line, and the ending it carries already.
 */
export function contextRoom(
  limit: number,
  rewrite: HeavyCheckRewrite,
  contexts: readonly string[],
  ending: string | null,
): number {
  const context = heavyCheckContext(rewrite, contexts, ending);
  return limit - (context === null ? 0 : context.length + CONTEXT_SEPARATOR.length);
}

/**
 * The hook's answer for a call it lets run: the replaced command with the contexts and the
 * rewrite's own line, or the contexts alone, or nothing.
 */
export function answerWithHeavyCheck(
  reading: KnowledgeDeliveryReading,
  toolInput: unknown,
  rewrite: HeavyCheckRewrite,
  contexts: readonly string[],
  /** ADR-0728: the rules for every reply, which end the answer after all other context. */
  ending: string | null = null,
): string {
  const context = heavyCheckContext(rewrite, contexts, ending);
  if (rewrite.kind === "rewrite" && reading.shellRewrite !== undefined)
    return reading.shellRewrite.rewriteAnswer(
      toolInput,
      rewrite.command,
      context,
      rewrite.waitSeconds * 1000,
    );
  return context === null ? HOOK_NO_ANSWER : reading.contextAnswer(context);
}
