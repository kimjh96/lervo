import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { CliIo, CliServices } from "./types.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import { runKnowledgeDurableInstruction } from "./knowledge-durable-instruction-command.js";
import { runKnowledgeInstructionCapture } from "./knowledge-instruction-capture-command.js";
import { runInstructionBridge } from "./instruction-bridge-command.js";
import { crossCheckPlan } from "./plan-cross-check.js";
import { REMOVED_APPROVE_ITEM } from "./removed-approval-options.js";

export async function runKnowledgeInstruction(
  args: string[],
  io: CliIo,
  services?: Partial<
    Pick<
      CliServices,
      | "groundProductionRequest"
      | "crossCheckDurableInstruction"
      | "askKnowledgeRuleScope"
      | "crossCheckPlan"
    >
  >,
): Promise<number> {
  try {
    if (["intake", "status", "retire", "withdraw"].includes(args[0] ?? ""))
      return await runKnowledgeDurableInstruction(
        args,
        io,
        services?.groundProductionRequest === undefined ||
          services.crossCheckDurableInstruction === undefined
          ? undefined
          : {
              groundProductionRequest: services.groundProductionRequest,
              crossCheckDurableInstruction: services.crossCheckDurableInstruction,
              ...(services.askKnowledgeRuleScope === undefined
                ? {}
                : { askKnowledgeRuleScope: services.askKnowledgeRuleScope }),
            },
      );
    if (args[0] === "capture") return await runKnowledgeInstructionCapture(args.slice(1), io);
    if (args[0] !== "bridge")
      throw new CommandUsageError(
        "The instruction command supports intake, status, retire, withdraw, capture, and bridge.",
      );
    if (args.includes("--approve-item")) throw new CommandUsageError(REMOVED_APPROVE_ITEM);
    const parsed = parseArgs({
      args: args.slice(1),
      strict: true,
      allowPositionals: false,
      options: {
        root: { type: "string" },
        provider: { type: "string" },
        "cross-check-provider": { type: "string" },
        apply: { type: "string" },
        json: { type: "boolean" },
      },
    });
    if (parsed.values.provider !== "claude")
      throw new CommandUsageError(
        "The first instruction bridge profile requires --provider claude.",
      );
    const crossCheckProvider = parsed.values["cross-check-provider"];
    if (
      crossCheckProvider !== undefined &&
      crossCheckProvider !== "codex" &&
      crossCheckProvider !== "claude"
    )
      throw new CommandUsageError("--cross-check-provider must be codex or claude.");
    return await runInstructionBridge({
      repositoryRoot: resolve(io.cwd, parsed.values.root ?? "."),
      ...(parsed.values.apply === undefined ? {} : { applyPlanId: parsed.values.apply }),
      ...(crossCheckProvider === undefined ? {} : { provider: crossCheckProvider }),
      json: parsed.values.json === true,
      io,
      crossCheckPlan: services?.crossCheckPlan ?? crossCheckPlan,
    });
  } catch (error) {
    writeCommandError(io, error, { usage: knowledgeUsage });
    return 1;
  }
}
