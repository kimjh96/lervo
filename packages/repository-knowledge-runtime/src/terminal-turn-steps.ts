import { basename } from "node:path";
import {
  turnStepResultOutcome,
  turnStepResultSession,
  type TurnStepOutcome,
} from "./terminal-turn-step-result.js";

/** One tool call of a turn: whether it ran a verification command, and how that command ended. */
export interface TurnStep {
  verification: boolean;
  outcome: TurnStepOutcome;
}

/** Steps past this many are not read. */
const MAXIMUM_STEPS = 128;

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function executable(command: unknown): string | null {
  if (typeof command !== "string") return null;
  const normalized = command.replace(/^\s*nice\s+(?:-n\s+\d+\s+)?/u, "");
  const first = normalized
    .trim()
    .match(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:[^\s]+)\s+)*([\w./-]+)/u)?.[1];
  return first ? basename(first) : null;
}

function verificationCommand(command: unknown): boolean {
  if (
    typeof command !== "string" ||
    /[;&|`$<>\n]/u.test(command) ||
    /(?:^|\s)--?(?:help|version)(?:\s|$)/u.test(command)
  )
    return false;
  const words = command
    .replace(/^\s*nice\s+(?:-n\s+\d+\s+)?/u, "")
    .trim()
    .split(/\s+/u);
  const name = executable(command);
  if (["tsc", "pytest", "vitest", "jest", "eslint"].includes(name ?? "")) return true;
  if (!["pnpm", "npm", "yarn", "bun", "cargo", "go", "deno", "make"].includes(name ?? ""))
    return false;
  const operation = words[1] === "run" ? words[2] : words[1];
  return (
    typeof operation === "string" &&
    /^(?:test|check|typecheck|lint|build|[a-z0-9_.:-]+:(?:check|test))$/u.test(operation)
  );
}

/** Translate native tool records only; neither replies nor shell arguments prove success. */
export function extractTurnSteps(entries: readonly Record<string, unknown>[]): TurnStep[] {
  const steps: TurnStep[] = [];
  const byId = new Map<string, { step: TurnStep; tool: string }>();
  const sessions = new Map<string, TurnStep>();
  const polling = new Map<TurnStep, { origin: TurnStep; session: string }>();
  for (const entry of entries) {
    const payload = object(entry.payload);
    const message = object(entry.message);
    const content = message.content ?? payload.content;
    const blocks = Array.isArray(content) ? content.map(object) : [];
    const calls = [
      ...blocks.filter((b) => b.type === "tool_use"),
      ...(payload.type === "function_call" ? [payload] : []),
    ];
    for (const call of calls) {
      let input = object(call.input);
      if (typeof call.arguments === "string") {
        try {
          input = object(JSON.parse(call.arguments));
        } catch {
          /* Unknown arguments carry no evidence. */
        }
      }
      const tool = String(call.name).split(".").at(-1)!;
      const step: TurnStep = {
        outcome: "unknown",
        verification: verificationCommand(input.command ?? input.cmd),
      };
      steps.push(step);
      byId.set(String(call.id ?? call.call_id), { step, tool });
      if (tool === "write_stdin") {
        const session = String(input.session_id);
        const origin = sessions.get(session);
        if (origin) polling.set(step, { origin, session });
      }
    }
    for (const result of [
      ...blocks.filter((b) => b.type === "tool_result"),
      ...(payload.type === "function_call_output" ? [payload] : []),
    ]) {
      const called = byId.get(String(result.tool_use_id ?? result.call_id));
      if (called === undefined) continue;
      const { step, tool } = called;
      const native = { ...object(entry.toolUseResult), ...result };
      step.outcome = turnStepResultOutcome(native);
      const continuation = polling.get(step);
      if (continuation && step.outcome !== "unknown") {
        continuation.origin.outcome = step.outcome;
        sessions.delete(continuation.session);
      } else if (tool === "exec_command") {
        const session = turnStepResultSession(native);
        if (session !== null && step.outcome === "unknown") sessions.set(session, step);
      }
    }
  }
  return steps.slice(0, MAXIMUM_STEPS);
}
