import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openProjectStorage } from "@lervo/project-storage";
import {
  formatPlanLedgerLines,
  planLedgerLines,
  type PlanItem,
  type PlanItemEvidence,
  type PlanItemKind,
} from "@lervo/repository-knowledge";
import {
  capturePlanItem,
  closePlanItem,
  readPlanLedger,
  readWorkLedger,
  updatePlanItem,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { lookUpCommandSessionAgent } from "./session-agent.js";
import type { CliIo } from "./types.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { rememberWork } from "./work-memory.js";

export const planUsage = [
  "  lervo plan list [--all] [--root <path>] [--json]",
  "  lervo plan add --title <paraphrase> [--parent <item-id>] [--kind <objective|directive|plan|finding>] [--root <path>] [--json]",
  "  lervo plan start <item-id> [--root <path>] [--json]",
  "  lervo plan move <item-id> (--parent <item-id> | --root-level) [--root <path>] [--json]",
  "  lervo plan done <item-id> --reason <paraphrase> (--commit <sha> [--branch <ref>] | --release <tag> | --event <event-id>)... [--root <path>] [--json]",
  "  lervo plan cancel <item-id> --reason <paraphrase> [--root <path>] [--json]",
  "  lervo plan supersede <item-id> --by <item-id> --reason <paraphrase> [--root <path>] [--json]",
].join("\n");

const KINDS = new Set<PlanItemKind>(["objective", "directive", "plan", "finding"]);
const ACTIONS = new Set(["list", "add", "start", "move", "done", "cancel", "supersede"]);

function itemJson(item: PlanItem) {
  return { ...item };
}

interface PlanArguments {
  readonly action: string;
  readonly itemIds: readonly string[];
  readonly values: {
    readonly title?: string | undefined;
    readonly parent?: string | undefined;
    readonly kind?: string | undefined;
    readonly reason?: string | undefined;
    readonly by?: string | undefined;
    readonly "root-level"?: boolean | undefined;
  };
}

/** What the action needs of its own line, checked before the ledger opens (ADR-1032). */
function checkPlanArguments({ action, itemIds, values }: PlanArguments): void {
  if (action === "list") {
    if (itemIds.length !== 0) throw new CommandUsageError("plan list takes no item id.");
    return;
  }
  if (action === "add") {
    if (itemIds.length !== 0 || values.title === undefined)
      throw new CommandUsageError("plan add takes --title and no item id.");
    if (values.kind !== undefined && !KINDS.has(values.kind as PlanItemKind))
      throw new CommandUsageError(`--kind is one of ${[...KINDS].join(", ")}.`);
    return;
  }
  if (itemIds.length !== 1) throw new CommandUsageError(`plan ${action} takes one item id.`);
  if (action === "start") return;
  if (action === "move") {
    if ((values.parent === undefined) === (values["root-level"] !== true))
      throw new CommandUsageError("plan move takes exactly one of --parent or --root-level.");
    return;
  }
  if (values.reason === undefined) throw new CommandUsageError(`plan ${action} takes --reason.`);
  if (action === "supersede" && values.by === undefined)
    throw new CommandUsageError("plan supersede takes --by <item-id>.");
}

/**
 * ADR-0563: the agent-facing surface of the plan ledger. Items an agent adds here are kept as a
 * tree by Lervo, never dropped for space, and close as done only with evidence Lervo verifies.
 */
export async function runPlanCommand(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        title: { type: "string" },
        parent: { type: "string" },
        kind: { type: "string" },
        reason: { type: "string" },
        by: { type: "string" },
        commit: { type: "string", multiple: true },
        branch: { type: "string" },
        release: { type: "string", multiple: true },
        event: { type: "string", multiple: true },
        "root-level": { type: "boolean" },
        all: { type: "boolean" },
        json: { type: "boolean" },
      },
    });
  } catch (error) {
    writeCommandError(io, error, { usage: planUsage });
    return 1;
  }
  const [action, ...itemIds] = parsed.positionals;
  const values = parsed.values;
  const json = values.json === true;
  if (action === undefined || !ACTIONS.has(action)) {
    writeCommandError(io, new CommandUsageError("Specify a plan action."), { usage: planUsage });
    return 1;
  }
  try {
    checkPlanArguments({ action, itemIds, values });
  } catch (error) {
    writeCommandError(io, error, { json, usage: planUsage });
    return 1;
  }
  // A linked worktree's plan items belong to its registered repository, where its hooks read them.
  const opened = await openPlan(resolve(io.cwd, values.root ?? ".")).catch((error: unknown) => {
    writeCommandError(io, error, { json, usage: planUsage });
    return null;
  });
  if (opened === null) return 1;
  const { repositoryRoot, storage } = opened;
  try {
    if (action === "list") {
      const ledger = readPlanLedger(storage);
      const lines = planLedgerLines(ledger, { open: values.all !== true });
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, items: lines.map(({ item, depth }) => ({ ...itemJson(item), depth })) }, null, 2)}\n`
          : lines.length === 0
            ? "No open plan items.\n"
            : `${formatPlanLedgerLines(lines)}\n`,
      );
      return 0;
    }
    if (action === "add") {
      const item = capturePlanItem(storage, {
        parentId: values.parent ?? null,
        kind: (values.kind ?? "plan") as PlanItemKind,
        title: values.title!,
        source: {
          origin: "agent_command",
          provider: null,
          sessionDigest: null,
          transcriptOffset: null,
        },
      });
      return report(io, json, item, "Captured");
    }
    const itemId = itemIds[0]!;
    if (action === "start")
      return report(io, json, updatePlanItem(storage, { itemId, state: "in_progress" }), "Started");
    if (action === "move")
      return report(
        io,
        json,
        updatePlanItem(storage, { itemId, parentId: values.parent ?? null }),
        "Moved",
      );
    const reason = values.reason!;
    if (action === "done") {
      const evidence: PlanItemEvidence[] = [
        ...(values.commit ?? []).map((ref) => ({
          kind: "commit" as const,
          ref,
          branch: values.branch ?? null,
        })),
        ...(values.release ?? []).map((ref) => ({ kind: "release" as const, ref, branch: null })),
        ...(values.event ?? []).map((ref) => ({ kind: "event" as const, ref, branch: null })),
      ];
      const closed = await closePlanItem(storage, {
        repositoryRoot,
        itemId,
        state: "done",
        reason,
        evidence,
      });
      await rememberClose({ storage, repositoryRoot, item: closed, io, environment });
      return report(io, json, closed, "Closed");
    }
    const closed = await closePlanItem(storage, {
      repositoryRoot,
      itemId,
      state: action === "cancel" ? "cancelled" : "superseded",
      reason,
      supersededBy: values.by ?? null,
    });
    await rememberClose({ storage, repositoryRoot, item: closed, io, environment });
    return report(io, json, closed, "Closed");
  } catch (error) {
    writeCommandError(io, error, { json, usage: planUsage });
    return 1;
  } finally {
    await storage.close();
  }
}

async function openPlan(path: string) {
  const roots = await resolveCommandRoots(path);
  return {
    repositoryRoot: roots.executionRoot,
    storage: await openProjectStorage(roots.evidenceRoot),
  };
}

/**
 * ADR-0701 decisions 2 and 3: a close in an agent's session is that agent's memory, a result when
 * done and a decision with its reason otherwise. A close outside an agent's session names no one,
 * so it writes nothing. A work record closed here is not the closer's work: its worker's `done`
 * already wrote the result, so it writes nothing either.
 */
async function rememberClose(input: {
  storage: Parameters<typeof rememberWork>[0]["storage"];
  repositoryRoot: string;
  item: PlanItem;
  io: CliIo;
  environment: NodeJS.ProcessEnv;
}): Promise<void> {
  const { item } = input;
  const { closed } = item;
  if (
    closed === null ||
    (item.state !== "done" && item.state !== "cancelled" && item.state !== "superseded")
  )
    return;
  // The evidence as the close recorded it, which Lervo resolved and verified.
  const refs = (kind: "commit" | "release") =>
    closed.evidence.flatMap((evidence) => (evidence.kind === kind ? [evidence.ref] : []));
  if (readWorkLedger(input.storage).records.has(item.itemId)) return;
  const lookup = await lookUpCommandSessionAgent(input.environment).catch(() => null);
  if (lookup?.status !== "agent") return;
  await rememberWork({
    storage: input.storage,
    repositoryRoot: input.repositoryRoot,
    change: {
      kind: "plan_closed",
      closer: { agentId: lookup.agent.agentId, workspaceId: lookup.agent.conversationId },
      item: { itemId: item.itemId, title: item.title },
      state: item.state,
      reason: closed.reason,
      commits: refs("commit"),
      tags: refs("release"),
    },
    io: input.io,
    now: new Date(closed.closedAt),
  });
}

function report(io: CliIo, json: boolean, item: PlanItem, verb: string): number {
  io.stdout(
    json
      ? `${JSON.stringify({ schemaVersion: 1, item: itemJson(item) }, null, 2)}\n`
      : `${verb} ${item.itemId} [${item.state}] ${item.title}\n`,
  );
  return 0;
}
