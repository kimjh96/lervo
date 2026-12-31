// ADR-0719: the session-start handlers that carry the owner rules that apply to every action, one
// part each. Claude Code takes each handler's answer into the model's context whole up to 10,000
// characters, so a set larger than one answer needs several handlers. They form one Lervo group
// for the sources after which the model no longer holds earlier context; a resume keeps it.
import { applyEdits, modify, parse } from "jsonc-parser";

import { REPOSITORY_RULE_PART_HANDLERS } from "./knowledge-repository-rule-set.js";
import { FORMAT, type TerminalIntegrationProvider } from "./terminal-integration-contract.js";
import { isObject } from "./terminal-integration-files.js";

/** The session-start sources whose model holds none of the session's earlier hook context. */
export const RULE_PART_SOURCES = "startup|clear|compact|fork";
const RULE_PART_TIMEOUT_SECONDS = 30;

/** Whether `command` runs Lervo's terminal hook as a rule part handler, through any launcher. */
export function isRulePartCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+--rule-part\s+[1-9]\d?(?:\s|$)/u.test(command)
  );
}

/** The option that makes a session-start handler carry part `part`. */
export const rulePartOption = (part: number) => `--rule-part ${part}`;

function expectedGroup(command: string) {
  return {
    matcher: RULE_PART_SOURCES,
    hooks: Array.from({ length: REPOSITORY_RULE_PART_HANDLERS }, (_, index) => ({
      type: "command",
      command: `${command} ${rulePartOption(index + 1)}`,
      timeout: RULE_PART_TIMEOUT_SECONDS,
    })),
  };
}

/**
 * The settings `output` with Lervo's one group of rule part handlers running `command`, for the
 * providers that answer a session start. An earlier Lervo group is replaced; a group that runs a
 * part handler beside a handler of the user's is a blocker, since Lervo cannot replace it without
 * touching the user's handler.
 */
export function mergeRulePartHandlers(
  output: string,
  provider: TerminalIntegrationProvider,
  command: string,
): { content: string } | { blocker: "invalid_hook_shape" | "conflicting_lervo_hook" } {
  if (provider !== "claude") return { content: output };
  const root = parse(output, [], { allowTrailingComma: true, disallowComments: false }) as unknown;
  const hooks = isObject(root) && isObject(root.hooks) ? root.hooks : {};
  const groups = hooks.SessionStart ?? [];
  if (!Array.isArray(groups) || !groups.every(isObject)) return { blocker: "invalid_hook_shape" };
  const lervo: number[] = [];
  for (const [index, group] of groups.entries()) {
    if (!Array.isArray(group.hooks) || !group.hooks.every(isObject))
      return { blocker: "invalid_hook_shape" };
    const parts = group.hooks.filter((entry) => isRulePartCommand(entry.command)).length;
    if (parts === 0) continue;
    if (parts !== group.hooks.length) return { blocker: "conflicting_lervo_hook" };
    lervo.push(index);
  }
  const expected = expectedGroup(command);
  const only = lervo.length === 1 ? groups[lervo[0]!] : undefined;
  if (only !== undefined && JSON.stringify(only) === JSON.stringify(expected))
    return { content: output };
  let content = output;
  for (const index of lervo.toReversed())
    content = applyEdits(
      content,
      modify(content, ["hooks", "SessionStart", index], undefined, { formattingOptions: FORMAT }),
    );
  content = applyEdits(
    content,
    modify(content, ["hooks", "SessionStart", -1], expected, {
      formattingOptions: FORMAT,
      isArrayInsertion: true,
    }),
  );
  return { content };
}
