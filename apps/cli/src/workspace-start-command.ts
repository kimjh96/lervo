import { parseArgs } from "node:util";

import { CommandFailure, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";
import { markConversationDone } from "./workspace-agent-done.js";
import { isWorkLine, MAXIMUM_WORK_LINE } from "./work-command.js";
import { startAgentConversation } from "./workspace-agent-start.js";
import {
  openWorkspace,
  parseConversationMode,
  startWorkspaceFromInstruction,
} from "./workspace-launch-service.js";

const MAX_INSTRUCTION_BYTES = 256 * 1024;

export const workspaceStartUsage = `  lervo workspace start --repository <project-id> [--provider <provider>] [--mode native|cli] [--model <model>] [--title <title>] [--started-by <agent-id> --done-when <text> [--lead <agent-id>]] --json < instruction
  lervo workspace done [--json]
  lervo workspace open --workspace <workspace-id> [--mode native|cli] --json`;

async function runStart(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      repository: { type: "string" },
      provider: { type: "string" },
      mode: { type: "string" },
      model: { type: "string" },
      title: { type: "string" },
      "started-by": { type: "string" },
      lead: { type: "string" },
      "done-when": { type: "string" },
      json: { type: "boolean" },
    },
  });
  const json = values.json === true;
  try {
    if (values.repository === undefined)
      throw new CommandFailure("launch_intent_invalid", "--repository is required.");
    if (io.stdin === undefined)
      throw new CommandFailure("launch_intent_invalid", "The instruction must arrive on stdin.");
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
      throw new CommandFailure("launch_intent_invalid", "--lead needs --started-by.");
    const doneWhen = values["done-when"]?.trim() ?? "";
    if (startedBy !== undefined && !isWorkLine(doneWhen))
      throw new CommandFailure(
        "launch_intent_invalid",
        `--started-by needs --done-when: one line of 1 to ${MAXIMUM_WORK_LINE} characters.`,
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
            ...(values.lead === undefined ? {} : { lead: values.lead }),
          });
    io.stdout(
      json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Workspace started.\nworkspace: ${result.workspaceId}\nbranch: ${result.branch}\nworkstream: ${result.workstreamId}\nsession: ${result.sessionId}\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json });
    return 1;
  }
}

async function runOpen(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({
    args,
    strict: true,
    options: { workspace: { type: "string" }, mode: { type: "string" }, json: { type: "boolean" } },
  });
  const json = values.json === true;
  try {
    if (values.workspace === undefined)
      throw new CommandFailure("launch_intent_invalid", "--workspace is required.");
    const result = await openWorkspace(values.workspace, parseConversationMode(values.mode));
    io.stdout(
      json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Workspace opened.\nworkspace: ${result.workspaceId}\nsession: ${result.sessionId}\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json });
    return 1;
  }
}

/** Declares the calling session's sub-conversation done, so it closes (ADR-0666). */
async function runDone(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({ args, strict: true, options: { json: { type: "boolean" } } });
  const json = values.json === true;
  try {
    const result = await markConversationDone();
    io.stdout(
      json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Marked ${result.workspaceId} done; it closes once no session in it works.\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json });
    return 1;
  }
}

export async function runWorkspaceLaunchCommand(
  action: "start" | "open" | "done",
  args: string[],
  io: CliIo,
): Promise<number> {
  if (action === "done") return runDone(args, io);
  return action === "start" ? runStart(args, io) : runOpen(args, io);
}
