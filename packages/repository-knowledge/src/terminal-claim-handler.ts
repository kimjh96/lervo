// The claim handler in a conversation worktree's local provider settings (Lervo ADE coordination,
// "Where the handler runs"). Lervo owns the `PreToolUse` handler there whose whole command is one
// Lervo writes. Every other entry is the user's and stays, a command of theirs that runs Lervo's
// hook inside it included, as the installer keeps the user's handlers in `.claude/settings.json`.
import { applyEdits, type FormattingOptions, modify, parse, type ParseError } from "jsonc-parser";

import { isObject } from "./terminal-integration-files.js";

/** The claim handler Lervo writes: its command, the tools it matches, and its timeout. */
export interface ClaimHandler {
  readonly command: string;
  readonly matcher: string;
  readonly timeoutSeconds: number;
}

/** Why Lervo left a settings file as it was rather than write its claim handler there. */
export type ClaimHandlerBlocker =
  | "settings_unreadable"
  | "invalid_hook_shape"
  /** A handler of the user's runs beside Lervo's claim handler in one group, or around it. */
  | "handler_shared";

export type ClaimHandlerMerge =
  | { readonly content: string; readonly changed: boolean }
  | { readonly blocker: ClaimHandlerBlocker };

const FORMAT: FormattingOptions = { insertSpaces: true, tabSize: 2, eol: "\n" };

/**
 * Every command Lervo writes as a claim handler, whole: the CLI's terminal hook, or a host
 * launcher as one single-quoted shell word.
 */
const LERVO_CLAIM_COMMAND =
  /^(?:lervo terminal hook|node '(?:[^']|'"'"')*\/launcher\.mjs') --provider [a-z]+ --contract \d+ --claim$/u;

/** Whether `command` is one Lervo wrote, so Lervo may change it. */
function isLervoCommand(command: unknown): boolean {
  return typeof command === "string" && LERVO_CLAIM_COMMAND.test(command);
}

/** Whether `command` runs Lervo's terminal hook as the claim handler, the user's own included. */
function runsClaim(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+--claim(?![\w-])/u.test(command)
  );
}

/** `text` with the value at `path` replaced and every other byte kept. */
function withValue(text: string, path: (string | number)[], value: unknown): string {
  return applyEdits(text, modify(text, path, value, {}));
}

/**
 * The settings with `handler` as Lervo's one claim group, after the user's own `PreToolUse`
 * groups. A Lervo group from an earlier start is brought to `handler` in place; a file that is not
 * settings, or where a handler of the user's shares Lervo's, is a blocker and stays as it is.
 */
export function mergeClaimHandler(
  existing: string | null,
  handler: ClaimHandler,
): ClaimHandlerMerge {
  const text = existing ?? "";
  let root: unknown = {};
  if (text.trim() !== "") {
    const errors: ParseError[] = [];
    root = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
    if (errors.length > 0) return { blocker: "settings_unreadable" };
  }
  if (!isObject(root)) return { blocker: "settings_unreadable" };
  const hooks = root.hooks;
  if (hooks !== undefined && !isObject(hooks)) return { blocker: "invalid_hook_shape" };
  const groups = hooks?.PreToolUse ?? [];
  if (!Array.isArray(groups) || !groups.every(isObject)) return { blocker: "invalid_hook_shape" };
  const lervo: number[] = [];
  for (const [index, group] of groups.entries()) {
    if (!Array.isArray(group.hooks) || !group.hooks.every(isObject))
      return { blocker: "invalid_hook_shape" };
    const claims = group.hooks.filter((entry) => runsClaim(entry.command)).length;
    if (claims === 0) continue;
    if (group.hooks.length !== 1 || !group.hooks.every((entry) => isLervoCommand(entry.command)))
      return { blocker: "handler_shared" };
    lervo.push(index);
  }
  let content = text;
  for (const index of lervo) {
    const group = ["hooks", "PreToolUse", index];
    const entry = [...group, "hooks", 0];
    const current = groups[index] as { matcher?: unknown; hooks: Record<string, unknown>[] };
    if (current.matcher !== handler.matcher)
      content = withValue(content, [...group, "matcher"], handler.matcher);
    if (current.hooks[0]?.command !== handler.command)
      content = withValue(content, [...entry, "command"], handler.command);
    if (current.hooks[0]?.timeout !== handler.timeoutSeconds)
      content = withValue(content, [...entry, "timeout"], handler.timeoutSeconds);
  }
  if (lervo.length > 0) return { content, changed: content !== text };
  if (text.trim() === "") content = "{}\n";
  const group = {
    matcher: handler.matcher,
    hooks: [{ type: "command", command: handler.command, timeout: handler.timeoutSeconds }],
  };
  content = applyEdits(
    content,
    modify(content, ["hooks", "PreToolUse", -1], group, {
      formattingOptions: FORMAT,
      isArrayInsertion: true,
    }),
  );
  return { content: content.endsWith("\n") ? content : `${content}\n`, changed: true };
}

/**
 * `text` with every claim handler Lervo wrote running `command` instead, and every other byte
 * kept, or null when it holds none. Text that does not parse holds none.
 */
export function moveClaimHandler(text: string, command: string): string | null {
  const errors: ParseError[] = [];
  const root: unknown = parse(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !isObject(root) || !isObject(root.hooks)) return null;
  const groups: unknown = root.hooks.PreToolUse;
  let held = false;
  let content = text;
  for (const [index, group] of (Array.isArray(groups) ? groups : []).entries()) {
    const hooks: unknown = isObject(group) ? group.hooks : null;
    for (const [at, entry] of (Array.isArray(hooks) ? hooks : []).entries()) {
      if (!isObject(entry) || !isLervoCommand(entry.command)) continue;
      held = true;
      if (entry.command !== command)
        content = withValue(
          content,
          ["hooks", "PreToolUse", index, "hooks", at, "command"],
          command,
        );
    }
  }
  return held ? content : null;
}

/**
 * Whether some settings file runs Lervo's claim handler for exactly `matcher`, so a hosted session
 * needs none of its own. A file that does not parse counts as absent, as the provider ignores it.
 */
export function claimHandlerCovered(settings: readonly string[], matcher: string): boolean {
  return settings.some((text) => {
    const errors: ParseError[] = [];
    const root: unknown = parse(text, errors, { allowTrailingComma: true });
    if (errors.length > 0 || !isObject(root) || !isObject(root.hooks)) return false;
    const groups = root.hooks.PreToolUse;
    return (
      Array.isArray(groups) &&
      groups.some(
        (group) =>
          isObject(group) &&
          group.matcher === matcher &&
          Array.isArray(group.hooks) &&
          group.hooks.some((entry) => isObject(entry) && runsClaim(entry.command)),
      )
    );
  });
}
