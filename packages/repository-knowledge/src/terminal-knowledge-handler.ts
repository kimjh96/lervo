// The knowledge handler in a repository's provider settings (ADR-0687, delivery, "Before an
// action"): one `PreToolUse` group whose only handler runs Lervo's terminal hook with
// `--knowledge`, for the tools whose calls bring rules. Every other group is the user's and stays.
import { applyEdits, modify, parse } from "jsonc-parser";

import { FORMAT, type TerminalIntegrationProvider } from "./terminal-integration-contract.js";
import { isObject } from "./terminal-integration-files.js";

/**
 * The tools each provider's pre-tool hook sends for knowledge, as its matcher takes them. They
 * match the adapter's knowledge reading, which classifies each call. Codex runs the hook only in a
 * path its owner trusted, which Lervo never asks for; until it runs, its sessions get their rules
 * with the prompt and are held only at Lervo's Git hooks and claim check.
 */
export const KNOWLEDGE_HOOK_TOOLS: Readonly<Partial<Record<TerminalIntegrationProvider, string>>> =
  {
    claude: "Read|Grep|Glob|Bash|Edit|Write|MultiEdit|NotebookEdit",
    codex: "Bash|apply_patch",
  };
/** A knowledge hook answers within 3 seconds or says nothing, so this bound is never reached. */
export const KNOWLEDGE_HOOK_TIMEOUT_SECONDS = 10;

/** Whether `command` runs Lervo's terminal hook as the knowledge handler, through any launcher. */
export function isKnowledgeCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+--knowledge(?:\s|$)/u.test(command)
  );
}

function expectedGroup(command: string, matcher: string) {
  return {
    matcher,
    hooks: [{ type: "command", command, timeout: KNOWLEDGE_HOOK_TIMEOUT_SECONDS }],
  };
}

function isExpected(group: Record<string, unknown>, command: string, matcher: string): boolean {
  return JSON.stringify(group) === JSON.stringify(expectedGroup(command, matcher));
}

/**
 * The settings `output` with Lervo's one knowledge group for `command`. An earlier Lervo group is
 * replaced; a group that runs the knowledge handler beside a handler of the user's is a blocker,
 * since Lervo cannot replace it without touching the user's handler.
 */
export function mergeKnowledgeHandler(
  output: string,
  provider: TerminalIntegrationProvider,
  command: string,
): { content: string } | { blocker: "invalid_hook_shape" | "conflicting_lervo_hook" } {
  const matcher = KNOWLEDGE_HOOK_TOOLS[provider];
  if (matcher === undefined) return { content: output };
  const root = parse(output, [], { allowTrailingComma: true, disallowComments: false }) as unknown;
  const hooks = isObject(root) && isObject(root.hooks) ? root.hooks : {};
  const groups = hooks.PreToolUse ?? [];
  if (!Array.isArray(groups) || !groups.every(isObject)) return { blocker: "invalid_hook_shape" };
  const lervo: number[] = [];
  for (const [index, group] of groups.entries()) {
    if (!Array.isArray(group.hooks) || !group.hooks.every(isObject))
      return { blocker: "invalid_hook_shape" };
    const handlers = group.hooks.filter((entry) => isKnowledgeCommand(entry.command)).length;
    if (handlers === 0) continue;
    if (handlers !== group.hooks.length) return { blocker: "conflicting_lervo_hook" };
    lervo.push(index);
  }
  const only = lervo.length === 1 ? groups[lervo[0]!] : undefined;
  if (only !== undefined && isExpected(only, command, matcher)) return { content: output };
  let content = output;
  for (const index of lervo.toReversed())
    content = applyEdits(
      content,
      modify(content, ["hooks", "PreToolUse", index], undefined, { formattingOptions: FORMAT }),
    );
  content = applyEdits(
    content,
    modify(content, ["hooks", "PreToolUse", -1], expectedGroup(command, matcher), {
      formattingOptions: FORMAT,
      isArrayInsertion: true,
    }),
  );
  return { content };
}
