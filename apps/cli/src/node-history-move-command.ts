import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { NodeFleetApplyError } from "./node-fleet-apply.js";
import { applyNodeHistoryMove } from "./node-history-move.js";
import { planNodeHistoryMove, type NodeHistoryMovePlan } from "./node-history-move-plan.js";
import { restoreNodeHistoryMove } from "./node-history-move-restore.js";
import { inspectNodeHistoryMoveSubject } from "./node-history-move-subject.js";
import type { CliIo } from "./types.js";

export const nodeHistoryMoveUsage = [
  "  lervo repository node move-history plan --root <absolute-path> [--json]",
  "  lervo repository node move-history apply --root <absolute-path> --plan <plan-id> --write [--json]",
  "  lervo repository node move-history restore --root <absolute-path> --write [--json]",
].join("\n");

function planText(plan: NodeHistoryMovePlan): string {
  const lines = [
    `Node history move: ${plan.outcome}`,
    `plan: ${plan.planId}`,
    `node: ${plan.nodeId} (${plan.node.reason})`,
    `carry: ${plan.source.head?.seq ?? 0} events, ${plan.source.eventDatabaseBytes} event bytes, ${plan.source.cas.objects} CAS objects (${plan.source.cas.bytes} bytes)`,
    `carried entries: ${plan.source.carried.join(", ") || "none"}; kept at the old checkout: ${plan.source.kept.join(", ") || "none"}`,
    `quarantined here: ${plan.target.quarantined.join(", ") || "none"} (${plan.target.head?.seq ?? 0} events, kept, never merged)`,
    `space: ${plan.space.requiredBytes} bytes needed, ${plan.space.availableBytes} free`,
    `readiness limit: ${plan.readinessLimitSeconds} seconds`,
    `writers ignoring the marker: ${
      plan.writers.status === "unreadable"
        ? "process table unreadable"
        : plan.writers.stale
            .map(
              (writer) => `${writer.kind} ${writer.pid ?? "(pointer)"} ${writer.cliVersion ?? "?"}`,
            )
            .join(", ") || "none"
    }`,
    ...plan.blockers.map((blocker) => `blocked: ${blocker.code}: ${blocker.message}`),
    "This plan is read-only. Apply it with the exact plan ID.",
  ];
  return `${lines.join("\n")}\n`;
}

function parse(args: string[]) {
  return parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      plan: { type: "string" },
      write: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
}

/** ADR-0681: `lervo repository node move-history plan|apply|restore`; it never runs on its own. */
export async function runNodeHistoryMoveCommand(args: string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parse(args);
  } catch (error) {
    writeCommandError(io, error, { usage: nodeHistoryMoveUsage });
    return 1;
  }
  const [action] = parsed.positionals;
  const { root, plan: planId, write, json } = parsed.values;
  const valid =
    parsed.positionals.length === 1 &&
    root !== undefined &&
    isAbsolute(root) &&
    ((action === "plan" && write !== true && planId === undefined) ||
      (action === "apply" && write === true && planId !== undefined) ||
      (action === "restore" && write === true && planId === undefined));
  if (!valid) {
    writeCommandError(io, new CommandUsageError("The Node history move arguments are invalid."), {
      usage: nodeHistoryMoveUsage,
    });
    return 1;
  }
  const output = (value: unknown, text: string) =>
    io.stdout(json ? `${JSON.stringify(value, null, 2)}\n` : text);
  try {
    if (action === "restore") {
      const receipt = await restoreNodeHistoryMove(root);
      output(receipt, `Node history move restore: ${receipt.restored}\n`);
      return 0;
    }
    if (action === "plan") {
      const plan = await planNodeHistoryMove(await inspectNodeHistoryMoveSubject(root));
      output(plan, planText(plan));
      return plan.outcome === "ready" ? 0 : 1;
    }
    const receipt = await applyNodeHistoryMove({
      subject: () => inspectNodeHistoryMoveSubject(root),
      planId: planId!,
    });
    output(
      receipt,
      `Node history moved.\nmove: ${receipt.moveId}\nhead: ${receipt.head?.seq ?? 0} ${receipt.head?.eventHash ?? ""}\nrefused window: ${receipt.timings.refusedWindowMs} ms; held: ${receipt.timings.holdMs} ms\nreadiness: ${receipt.node.readiness.status}\nregistry: ${receipt.node.registry.change}\nUndo the old checkout's moved marker with \`lervo repository node move-history restore --root <old checkout> --write\`.\n`,
    );
    return 0;
  } catch (error) {
    // Node fleet and history move messages are fixed and path-free; any other is withheld.
    if (error instanceof NodeFleetApplyError)
      writeCommandError(io, error, { prefix: "Node history move failed: " });
    else
      writeCommandError(
        io,
        new CommandFailure("node_history_move_failed", "Node history move failed."),
        {},
      );
    return 1;
  }
}
