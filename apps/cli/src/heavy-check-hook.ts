// The knowledge pre-tool hook's part in capping heavy checks (ADR-0717): it decides the rewrite
// before any deadline, from the call alone, and every answer that lets the call run carries it.
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";

import { findLervoCli, type HeavyCheckRewrite, heavyCheckRewrite } from "./heavy-check-rewrite.js";

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The rewrite for one call: none for a provider without `shellRewrite`, a call that runs no shell
 * command, or a light one. A call the provider's reading cannot read is left as it is.
 */
export function heavyCheckHookRewrite(
  reading: KnowledgeDeliveryReading,
  toolName: string,
  toolInput: unknown,
  environment: NodeJS.ProcessEnv,
): HeavyCheckRewrite {
  try {
    const call = reading.shellRewrite?.shellCall(toolName, toolInput) ?? null;
    if (call === null) return { kind: "none" };
    return heavyCheckRewrite({
      ...call,
      locateCli: () =>
        findLervoCli({
          pathEnvironment: environment.PATH ?? process.env.PATH,
          homeDirectory: environment.HOME ?? homedir(),
          isExecutable: executable,
        }),
    });
  } catch {
    return { kind: "none" };
  }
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
): string {
  const all = rewrite.kind === "none" ? contexts : [...contexts, rewrite.context];
  const context = all.length === 0 ? null : all.join("\n\n");
  if (rewrite.kind === "rewrite" && reading.shellRewrite !== undefined)
    return reading.shellRewrite.rewriteAnswer(toolInput, rewrite.command, context);
  return context === null ? "{}\n" : reading.contextAnswer(context);
}
