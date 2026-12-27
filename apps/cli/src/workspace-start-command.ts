import { parseArgs, type ParseArgsConfig } from "node:util";

import { messageText } from "@lervo/message-catalog";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";
import { isWorkLine, ITEM_ID, MAXIMUM_WORK_LINE } from "./work-command-arguments.js";
import { isNamedOrigin } from "./work-named-origin.js";
import { startAgentConversation } from "./workspace-agent-start.js";
import {
  parseConversationMode,
  startWorkspaceFromInstruction,
} from "./workspace-launch-service.js";
import { openWorkspace } from "./workspace-open-service.js";

const MAX_INSTRUCTION_BYTES = 256 * 1024;

export const workspaceStartUsage = `  lervo workspace start --repository <project-id> [--provider <provider>] [--mode native|cli] [--model <model>] [--title <title>] [--started-by <agent-id> --done-when <text> --from <message-id>|none [--lead <agent-id>] [--parent <item-id>]] --json < instruction
  lervo workspace open --workspace <workspace-id> [--mode native|cli] --json`;

async function runStart(args: string[], io: CliIo): Promise<number> {
  const { values } = launchArguments(args, {
    repository: { type: "string" },
    provider: { type: "string" },
    mode: { type: "string" },
    model: { type: "string" },
    title: { type: "string" },
    "started-by": { type: "string" },
    lead: { type: "string" },
    parent: { type: "string" },
    from: { type: "string" },
    "done-when": { type: "string" },
    json: { type: "boolean" },
  });
  if (values.repository === undefined)
    throw new CommandFailure(
      "launch_intent_invalid",
      messageText("workspaceLaunch.optionMissing", { option: "--repository" }),
    );
  if (io.stdin === undefined)
    throw new CommandFailure(
      "launch_intent_invalid",
      messageText("workspaceLaunch.instructionMissing"),
    );
  const mode = parseConversationMode(values.mode);
  const options = {
    instruction: await io.stdin(MAX_INSTRUCTION_BYTES),
    repository: values.repository,
    ...(mode === undefined ? {} : { mode }),
    ...(values.provider === undefined ? {} : { provider: values.provider }),
    ...(values.model === undefined ? {} : { model: values.model }),
    ...(values.title === undefined ? {} : { title: values.title }),
  };
  const startedBy = values["started-by"];
  if (startedBy === undefined && values.lead !== undefined)
    throw new CommandFailure(
      "launch_intent_invalid",
      messageText("workspaceLaunch.needsStartedBy", { option: "--lead" }),
    );
  if (startedBy === undefined && values.parent !== undefined)
    throw new CommandFailure(
      "launch_intent_invalid",
      messageText("workspaceLaunch.needsStartedBy", { option: "--parent" }),
    );
  if (values.parent !== undefined && !ITEM_ID.test(values.parent))
    throw new CommandFailure("launch_intent_invalid", messageText("workspaceLaunch.parentId"));
  if (startedBy === undefined && values.from !== undefined)
    throw new CommandFailure(
      "launch_intent_invalid",
      messageText("workspaceLaunch.needsStartedBy", { option: "--from" }),
    );
  if (values.from !== undefined && !isNamedOrigin(values.from))
    throw new CommandFailure("launch_intent_invalid", messageText("workOrigin.form"));
  const doneWhen = values["done-when"]?.trim() ?? "";
  if (startedBy !== undefined && !isWorkLine(doneWhen))
    throw new CommandFailure(
      "launch_intent_invalid",
      messageText("workspaceLaunch.doneWhenMissing", { maximum: MAXIMUM_WORK_LINE }),
    );
  // A conversation an agent starts, for itself or a teammate to lead, opens when its turn ends
  // (ADR-0657, ADR-0700).
  const result =
    startedBy === undefined
      ? await startWorkspaceFromInstruction(options)
      : await startAgentConversation({
          ...options,
          startedBy,
          doneWhen,
          from: values.from,
          ...(values.lead === undefined ? {} : { lead: values.lead }),
          ...(values.parent === undefined ? {} : { parentId: values.parent }),
        });
  io.stdout(
    values.json === true
      ? `${JSON.stringify(result, null, 2)}\n`
      : `Workspace started.\nworkspace: ${result.workspaceId}\nbranch: ${result.branch}\nworkstream: ${result.workstreamId}\nsession: ${result.sessionId}\n`,
  );
  if (values.json !== true) for (const note of result.notes ?? []) io.stderr(`${note}\n`);
  return 0;
}

async function runOpen(args: string[], io: CliIo): Promise<number> {
  const { values } = launchArguments(args, {
    workspace: { type: "string" },
    mode: { type: "string" },
    json: { type: "boolean" },
  });
  if (values.workspace === undefined)
    throw new CommandFailure(
      "launch_intent_invalid",
      messageText("workspaceLaunch.optionMissing", { option: "--workspace" }),
    );
  const result = await openWorkspace(values.workspace, parseConversationMode(values.mode));
  io.stdout(
    values.json === true
      ? `${JSON.stringify(result, null, 2)}\n`
      : `Workspace opened.\nworkspace: ${result.workspaceId}\nsession: ${result.sessionId}\n`,
  );
  return 0;
}

/** A launch command line its action does not take; as text it is followed by the usage. */
class LaunchUsageError extends CommandUsageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, { ...options, code: "launch_intent_invalid" });
    this.name = "LaunchUsageError";
  }
}

/** The options of one launch action; an option it does not take is an invalid launch intent. */
function launchArguments<const T extends NonNullable<ParseArgsConfig["options"]>>(
  args: string[],
  options: T,
) {
  try {
    return parseArgs({ args, strict: true, options });
  } catch (error) {
    // `parseArgs` throws a TypeError for an unknown option or a missing value.
    if (error instanceof TypeError) throw new LaunchUsageError(error.message, { cause: error });
    throw error;
  }
}

/** Every refusal of a launch, its arguments' included, leaves through one error writer. */
export async function runWorkspaceLaunchCommand(
  action: "start" | "open",
  args: string[],
  io: CliIo,
): Promise<number> {
  try {
    return await (action === "start" ? runStart(args, io) : runOpen(args, io));
  } catch (error) {
    const json = args.includes("--json");
    writeCommandError(io, error, { json, usage: workspaceStartUsage });
    return 1;
  }
}
