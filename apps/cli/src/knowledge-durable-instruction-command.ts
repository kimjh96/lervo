import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  listDurableInstructionCandidates,
  loadDurableInstructionCandidate,
} from "@lervo/repository-knowledge";
import {
  generatedInstructionCapacity,
  instructionHeldSentence,
  withdrawInstructionCandidate,
  type GeneratedInstructionCapacity,
} from "@lervo/repository-knowledge-runtime";

import {
  intakeDurableInstruction,
  type DurableInstructionIntakeResult,
} from "./durable-instruction-intake.js";
import { retireDurableInstruction } from "./durable-instruction-retire.js";
import type { CliIo, CliServices } from "./types.js";
import { resolveCommandRoots } from "./terminal-roots.js";

async function intakeRequest(
  from: string | undefined,
  useStdin: boolean,
  io: CliIo,
): Promise<string> {
  if ((from === undefined) === !useStdin)
    throw new Error("Instruction intake requires exactly one of --from or --stdin.");
  const bytes = useStdin
    ? await (io.stdin?.() ?? Promise.reject(new Error("Standard input is unavailable.")))
    : await readFile(resolve(io.cwd, from!), "utf8");
  if (Buffer.byteLength(bytes) > 32 * 1024)
    throw new Error("The instruction intake request exceeds 32 KiB.");
  const value = JSON.parse(bytes) as { schemaVersion?: unknown; request?: unknown };
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 2 ||
    value.schemaVersion !== 1 ||
    typeof value.request !== "string" ||
    value.request.trim() === "" ||
    Buffer.byteLength(value.request) > 16 * 1024
  )
    throw new Error("Instruction intake expects {schemaVersion:1,request:<non-empty string>}.");
  return value.request;
}

function formatCandidate(candidate: Awaited<ReturnType<typeof loadDurableInstructionCandidate>>) {
  return [
    `candidate: ${candidate.candidateId}`,
    `rule: ${candidate.ruleId}`,
    `source: ${candidate.captureSource ?? "explicit_intake"}`,
    `target: ${candidate.targetPath}`,
    `proposed content hash: ${candidate.proposedContentHash}`,
    "",
    candidate.proposedMarkdown,
  ].join("\n");
}

/**
 * #834: the folder's limit and count when a stored rule could not be written because the folder is
 * full, so intake says the rule is held instead of looking like success. Null otherwise.
 */
async function heldAtLimit(
  repositoryRoot: string,
  result: DurableInstructionIntakeResult,
): Promise<GeneratedInstructionCapacity | null> {
  if (result.status !== "stored" || result.candidate === null) return null;
  const capacity = await generatedInstructionCapacity(repositoryRoot).catch(() => null);
  return capacity !== null && capacity.ruleCount >= capacity.limit ? capacity : null;
}

function formatIntake(
  result: DurableInstructionIntakeResult,
  fullFolder: GeneratedInstructionCapacity | null,
): string {
  const reasons = `reasons: ${result.reasonIds.join(", ") || "none"}`;
  if (result.status === "applied" || result.status === "current" || result.status === "stored") {
    const replaced =
      result.replacedPaths.length === 0 ? "" : `replaced: ${result.replacedPaths.join(", ")}\n`;
    // Issue #830: a rule the classifier called replaced, without this rule naming it, stays.
    const held =
      result.heldReplacementPaths.length === 0
        ? ""
        : `kept, not named as replaced: ${result.heldReplacementPaths.join(", ")} (retire one with lervo knowledge instruction retire <rule-id>)\n`;
    const commit = result.commitHash === null ? "" : `commit: ${result.commitHash}\n`;
    const state =
      fullFolder !== null && result.candidate !== null
        ? `Stored the owner rule as candidate ${result.candidate.candidateId}. ${instructionHeldSentence(fullFolder, result.candidate.candidateId)}`
        : result.status === "stored"
          ? "Stored the owner rule; the knowledge resident applies it on the convergence owner."
          : `Stored the owner rule (${result.status}).`;
    return `${state}\nrule: ${result.ruleId}\ntarget: ${result.targetPath}\n${replaced}${held}${commit}fidelity: ${result.fidelity}\n${reasons}\nUndo with lervo knowledge instruction retire ${result.ruleId}.\n`;
  }
  if (result.status === "queued")
    return `The owner rule waits in the private capture queue; the knowledge resident retries it until it is stored.\ncapture: ${result.captureId}\n${reasons}\n`;
  return `Durable instruction intake: ${result.status}\n${reasons}\nNo repository instruction was stored.\n`;
}

export async function runKnowledgeDurableInstruction(
  args: string[],
  io: CliIo,
  services?: Pick<CliServices, "groundProductionRequest" | "crossCheckDurableInstruction">,
): Promise<number> {
  const subcommand = args[0];
  if (subcommand === "intake") {
    const parsed = parseArgs({
      args: args.slice(1),
      strict: true,
      allowPositionals: false,
      options: {
        root: { type: "string" },
        provider: { type: "string" },
        from: { type: "string" },
        stdin: { type: "boolean" },
        json: { type: "boolean" },
      },
    });
    if (parsed.values.provider !== "codex" && parsed.values.provider !== "claude")
      throw new Error("Instruction intake requires --provider codex or --provider claude.");
    if (services === undefined)
      throw new Error("The durable-instruction grounding service is unavailable.");
    // An owner rule is repository-wide: from a linked worktree it goes to the registered repository.
    const repositoryRoot = (await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? ".")))
      .evidenceRoot;
    const result = await intakeDurableInstruction({
      repositoryRoot,
      provider: parsed.values.provider,
      request: await intakeRequest(parsed.values.from, parsed.values.stdin === true, io),
      now: new Date(),
      services,
    });
    const held = await heldAtLimit(repositoryRoot, result);
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(held === null ? result : { ...result, heldAtLimit: held }, null, 2)}\n`
        : formatIntake(result, held),
    );
    return ["applied", "current", "stored", "queued"].includes(result.status) ? 0 : 1;
  }
  if (subcommand === "status") {
    const parsed = parseArgs({
      args: args.slice(1),
      strict: true,
      allowPositionals: true,
      options: { root: { type: "string" }, json: { type: "boolean" } },
    });
    if (parsed.positionals.length > 1)
      throw new Error("Instruction status accepts at most one candidate ID.");
    // An owner rule is repository-wide: from a linked worktree it goes to the registered repository.
    const repositoryRoot = (await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? ".")))
      .evidenceRoot;
    const candidates =
      parsed.positionals.length === 1
        ? [
            await loadDurableInstructionCandidate({
              repositoryRoot,
              candidateId: parsed.positionals[0]!,
            }),
          ]
        : await listDurableInstructionCandidates(repositoryRoot);
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify({ schemaVersion: 1, candidates }, null, 2)}\n`
        : candidates.length === 0
          ? "No stored durable-instruction candidates wait to be applied.\n"
          : `${candidates.map(formatCandidate).join("\n\n")}\n`,
    );
    return 0;
  }
  if (subcommand === "retire") {
    const parsed = parseArgs({
      args: args.slice(1),
      strict: true,
      allowPositionals: true,
      options: { root: { type: "string" }, json: { type: "boolean" } },
    });
    if (parsed.positionals.length !== 1)
      throw new Error("Instruction retire requires one rule ID.");
    const result = await retireDurableInstruction({
      repositoryRoot: (await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? ".")))
        .evidenceRoot,
      ruleId: parsed.positionals[0]!,
    });
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Retired owner rule ${result.ruleId}.\npath: ${result.path}\n${result.commitHash === null ? "Commit the deletion with the current change.\n" : `commit: ${result.commitHash}\n`}`,
    );
    return 0;
  }
  if (subcommand === "withdraw") return withdraw(args.slice(1), io);
  throw new Error(
    "The instruction command supports intake, status, retire, withdraw, capture, and bridge.",
  );
}

/**
 * `withdraw <candidate-id> [--restore]` (#834): takes a stored rule that is not applied yet out of
 * the apply queue, keeping its bytes so `--restore` puts it back. The owner is told after the fact.
 */
async function withdraw(args: string[], io: CliIo): Promise<number> {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: { root: { type: "string" }, restore: { type: "boolean" }, json: { type: "boolean" } },
  });
  if (parsed.positionals.length !== 1)
    throw new Error("Instruction withdraw requires one candidate ID.");
  const repositoryRoot = (await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? ".")))
    .evidenceRoot;
  const candidateId = parsed.positionals[0]!;
  const restore = parsed.values.restore === true;
  const candidate = await withdrawInstructionCandidate({
    repositoryRoot,
    candidateId,
    restore,
    now: new Date(),
  });
  const title = candidate.instruction.title ?? candidate.ruleId;
  io.stdout(
    parsed.values.json
      ? `${JSON.stringify({ schemaVersion: 1, status: restore ? "restored" : "withdrawn", candidateId, ruleId: candidate.ruleId }, null, 2)}\n`
      : restore
        ? `Restored candidate ${candidateId} (${title}); the knowledge resident applies it in its next cycle.\nUndo with lervo knowledge instruction withdraw ${candidateId}.\n`
        : `Withdrew candidate ${candidateId} (${title}); it will not be applied.\nUndo with lervo knowledge instruction withdraw ${candidateId} --restore.\n`,
  );
  return 0;
}
