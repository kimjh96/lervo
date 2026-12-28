import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { messageText } from "@lervo/message-catalog";
import {
  listDurableInstructionCandidates,
  loadDurableInstructionCandidate,
  parseCitedSections,
  readCitedSections,
  type CitedSection,
} from "@lervo/repository-knowledge";
import {
  forgetRuleSource,
  instructionHeldAtIntake,
  instructionHeldSentence,
  withdrawInstructionCandidate,
  type GeneratedInstructionCapacity,
} from "@lervo/repository-knowledge-runtime";

import {
  intakeDurableInstruction,
  refusedDurableInstruction,
  type DurableInstructionIntakeResult,
} from "./durable-instruction-intake.js";
import {
  ALREADY_STATED_FROM_SAME_WORDS,
  EMPTY_INTAKE_RESULT,
} from "./durable-instruction-intake-outcomes.js";
import { correctionNextSteps } from "./durable-instruction-correction.js";
import {
  parseCorrects,
  parseOwnerWords,
  quoteRefusalSentence,
  resolveOwnerRuleSource,
} from "./durable-instruction-owner-words.js";
import { formatIntakeEnforcement } from "./durable-instruction-enforcement.js";
import { formatIntakeScope } from "./durable-instruction-scope.js";
import { retireDurableInstruction } from "./durable-instruction-retire.js";
import { confirmOwnerRetires } from "./durable-instruction-retire-owner.js";
import { retireStoredInstruction, storeHoldingRules } from "./durable-instruction-retire-store.js";
import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { terminalConfirmation } from "./terminal-confirmation.js";
import type { CliIo, CliServices } from "./types.js";
import { resolveCommandRoots } from "./terminal-roots.js";

async function intakeRequest(
  from: string | undefined,
  useStdin: boolean,
  io: CliIo,
): Promise<{
  request: string;
  ownerWords: string[];
  corrects: string | null;
  citedSections: CitedSection[];
}> {
  if ((from === undefined) === !useStdin)
    throw new CommandUsageError("Instruction intake requires exactly one of --from or --stdin.");
  const bytes = useStdin
    ? await (io.stdin?.() ?? Promise.reject(new Error("Standard input is unavailable.")))
    : await readFile(resolve(io.cwd, from!), "utf8");
  if (Buffer.byteLength(bytes) > 32 * 1024)
    throw new Error("The instruction intake request exceeds 32 KiB.");
  const value = JSON.parse(bytes) as {
    schemaVersion?: unknown;
    request?: unknown;
    ownerWords?: unknown;
    corrects?: unknown;
    citedSections?: unknown;
  };
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        !["schemaVersion", "request", "ownerWords", "corrects", "citedSections"].includes(key),
    ) ||
    value.schemaVersion !== 1 ||
    typeof value.request !== "string" ||
    value.request.trim() === "" ||
    Buffer.byteLength(value.request) > 16 * 1024
  )
    throw new Error(
      "Instruction intake expects {schemaVersion:1,request:<non-empty string>,ownerWords:[<sentence quoted from the owner>],corrects?:<rule ID the words are kept beside>,citedSections?:[{path,heading}]}.",
    );
  return {
    request: value.request,
    ownerWords: parseOwnerWords(value.ownerWords),
    corrects: parseCorrects(value.corrects),
    citedSections: value.citedSections === undefined ? [] : parseCitedSections(value.citedSections),
  };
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

/** #834: the full folder's count and limit when intake stored a rule it holds; null otherwise. */
async function heldAtLimit(
  repositoryRoot: string,
  result: DurableInstructionIntakeResult,
): Promise<GeneratedInstructionCapacity | null> {
  if (result.status !== "stored" || result.candidate === null) return null;
  return instructionHeldAtIntake(repositoryRoot, result.candidate).catch(() => null);
}

export function formatIntake(
  result: DurableInstructionIntakeResult,
  fullFolder: GeneratedInstructionCapacity | null,
): string {
  const reasons = `reasons: ${result.reasonIds.join(", ") || "none"}`;
  if (result.reasonIds.includes(ALREADY_STATED_FROM_SAME_WORDS))
    return `Stored no new rule: ${result.ruleId}, from the same message, already states this one${result.status === "stored" ? " and waits to be applied" : ""}.\nrule: ${result.ruleId}\ntarget: ${result.targetPath}\n${reasons}\n`;
  if (result.status === "applied" || result.status === "current" || result.status === "stored") {
    const replaced =
      result.replacedPaths.length === 0 ? "" : `replaced: ${result.replacedPaths.join(", ")}\n`;
    const partly =
      result.partlyReplacedPaths.length === 0
        ? ""
        : `${messageText("ownerRule.intake.partlyReplaced", { paths: result.partlyReplacedPaths.join(", ") })}\n`;
    // Issue #830: a rule the classifier called replaced stays unless the conflict check found
    // this rule reverses or repeats it (ADR-0782); each kept rule says why.
    const why = result.heldReplacementKept.map((kept) => `${kept.ruleId} ${kept.reason}`);
    const held =
      result.heldReplacementPaths.length === 0
        ? ""
        : `kept, not named as replaced: ${result.heldReplacementPaths.join(", ")}${why.length === 0 ? "" : ` (conflict check: ${why.join(", ")})`}; retire one with lervo knowledge instruction retire <rule-id>\n`;
    const commit = result.commitHash === null ? "" : `commit: ${result.commitHash}\n`;
    const state =
      fullFolder !== null && result.candidate !== null
        ? `Stored the owner rule as candidate ${result.candidate.candidateId}. ${instructionHeldSentence(fullFolder, result.candidate.candidateId)}`
        : result.status === "stored"
          ? "Stored the owner rule; the knowledge resident applies it on the convergence owner."
          : `Stored the owner rule (${result.status}).`;
    return `${state}\nrule: ${result.ruleId}\ntarget: ${result.targetPath}\n${replaced}${partly}${held}${commit}${formatIntakeScope(result.scope)}${formatIntakeEnforcement(result.enforcement, result.ruleId)}fidelity: ${result.fidelity}\n${reasons}\nUndo with lervo knowledge instruction retire ${result.ruleId}.\n`;
  }
  if (result.status === "queued" && result.reasonIds.includes("held_rules_full"))
    return `Not in force: the owner's words did not confirm this rule, and it waits for room among the held rules.\ncapture: ${result.captureId}\n${reasons}\nIt takes the place of a held rule you clear with lervo knowledge instruction capture --dismiss <capture-id>.\n`;
  if (result.status === "queued")
    return `The owner rule waits in the private capture queue; the knowledge resident retries it until it is stored.\ncapture: ${result.captureId}\n${reasons}\n`;
  if (result.status === "held") {
    const partial = result.reasonIds.includes("owner_words_partial")
      ? `${quoteRefusalSentence("owner_words_partial")}\n`
      : correctionNextSteps(result.reasonIds);
    return `Held, not in force: the owner's words do not confirm this rule, so it was not stored.\ncapture: ${result.captureId}\n${reasons}\n${partial}Tell the owner it is held. Quote the owner's sentences that state it, word for word, in ownerWords; or clear it with lervo knowledge instruction capture --dismiss ${result.captureId}.\n`;
  }
  // ADR-0710: a held-capture review closed this text before; it is not held again.
  const closedBy = result.reasonIds.find(
    (reason) => reason.startsWith("covered_by:") || reason === "feature_decision_not_rule",
  );
  if (result.status === "not_stored" && closedBy !== undefined && result.captureId !== null)
    return `Not stored: a review closed this rule before (${closedBy}), so it is not held again.\ncapture: ${result.captureId}\n${reasons}\nIf that close was wrong, bring it back with lervo knowledge instruction capture --reopen ${result.captureId}.\n`;
  const quote = result.reasonIds.some((reason) => reason.startsWith("owner_words_"))
    ? "An agent records an owner rule only with the owner's own sentences: quote them word for word in ownerWords, from a message the owner wrote in this project in the last seven days.\n"
    : "";
  const cited = result.reasonIds.some((reason) => reason.startsWith("cited_section"))
    ? "Each entry of citedSections names a Markdown file by its repository path and one of its headings, by its text or as Parent > Child; together the sections stay within 12 KiB. Submit it again once they do.\n"
    : "";
  return `Durable instruction intake: ${result.status}\n${reasons}\nNo repository instruction was stored.\n${quote}${cited}${correctionNextSteps(result.reasonIds)}`;
}

export async function runKnowledgeDurableInstruction(
  args: string[],
  io: CliIo,
  services?: Pick<CliServices, "groundProductionRequest" | "crossCheckDurableInstruction"> &
    Partial<Pick<CliServices, "askKnowledgeRuleScope">>,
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
      throw new CommandUsageError(
        "Instruction intake requires --provider codex or --provider claude.",
      );
    if (services === undefined)
      throw new Error("The durable-instruction grounding service is unavailable.");
    // An owner rule is repository-wide: from a linked worktree it goes to the registered repository.
    const repositoryRoot = (await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? ".")))
      .evidenceRoot;
    const { request, ownerWords, corrects, citedSections } = await intakeRequest(
      parsed.values.from,
      parsed.values.stdin === true,
      io,
    );
    const now = new Date();
    const source = await resolveOwnerRuleSource({
      repositoryRoot,
      request,
      ownerWords,
      corrects,
      now,
      confirm: terminalConfirmation,
    });
    // ADR-0809: each cited section is read from the repository, which stays canonical for it.
    // A corrected rule keeps the sections it cites unless the correction names others (ADR-0938).
    const kept =
      source.status === "owner" ? source.words.corrects?.source.citedSections : undefined;
    const cited = await readCitedSections(
      repositoryRoot,
      citedSections.length > 0
        ? citedSections
        : (kept ?? []).map(({ path, heading }) => ({ path, heading })),
    );
    const result =
      source.status === "refused"
        ? await refusedDurableInstruction({
            repositoryRoot,
            request,
            reasonId: source.reasonId,
            now,
          })
        : cited.status === "refused"
          ? { ...EMPTY_INTAKE_RESULT, status: "not_stored" as const, reasonIds: [cited.reasonId] }
          : await intakeDurableInstruction({
              repositoryRoot,
              provider: parsed.values.provider,
              request,
              owner: source.words,
              cited: cited.sections,
              now,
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
      throw new CommandUsageError("Instruction status accepts at most one candidate ID.");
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
  if (subcommand === "retire") return retire(args.slice(1), io, services);
  if (subcommand === "withdraw") return withdraw(args.slice(1), io);
  throw new CommandUsageError(
    "The instruction command supports intake, status, retire, withdraw, capture, and bridge.",
  );
}

/** `retire <rule-id>`: takes an owner rule out of force on the owner's words. */
async function retire(
  args: string[],
  io: CliIo,
  services: Pick<CliServices, "crossCheckDurableInstruction"> | undefined,
): Promise<number> {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      json: { type: "boolean" },
      provider: { type: "string" },
      "owner-words": { type: "string", multiple: true },
    },
  });
  if (parsed.positionals.length !== 1)
    throw new CommandUsageError("Instruction retire requires one rule ID.");
  const { provider } = parsed.values;
  if (provider !== undefined && provider !== "codex" && provider !== "claude")
    throw new CommandUsageError(
      "Instruction retire accepts --provider codex or --provider claude.",
    );
  const roots = await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? "."));
  const repositoryRoot = roots.evidenceRoot;
  const ruleId = parsed.positionals[0]!;
  // Once the store holds the owner rules, a rule is retired there, not as a file.
  const store = await storeHoldingRules(repositoryRoot, roots.executionRoot, ruleId);
  let evidence: string[];
  try {
    if (store !== null && store.text === null)
      throw new CommandFailure(
        "rule_not_in_force",
        `No owner rule ${ruleId} is in force in the knowledge store. Nothing changed.`,
      );
    evidence = await confirmOwnerRetires({
      repositoryRoot,
      ruleId,
      ...(store === null ? {} : { ruleText: store.text }),
      ownerWords: parseOwnerWords(parsed.values["owner-words"]),
      provider,
      now: new Date(),
      confirm: terminalConfirmation,
      crossCheck: services?.crossCheckDurableInstruction,
    });
  } catch (error) {
    await store?.storage.close();
    // A refusal names its reason, so the agent can tell the owner why the rule stays.
    if (!(error instanceof CommandFailure)) throw error;
    writeCommandError(io, error, { json: parsed.values.json === true });
    return 1;
  }
  if (store !== null) {
    try {
      const retired = await retireStoredInstruction(store.storage, ruleId, evidence);
      io.stdout(
        parsed.values.json
          ? `${JSON.stringify(retired, null, 2)}\n`
          : `Retired owner rule ${ruleId} (Lervo knowledge v${retired.version}). lervo knowledge rules restore ${ruleId} brings it back.\n`,
      );
      return 0;
    } finally {
      await store.storage.close();
    }
  }
  const result = await retireDurableInstruction({ repositoryRoot, ruleId });
  // The source of a retired rule is kept no longer; Git history keeps the rule itself.
  await forgetRuleSource(repositoryRoot, ruleId);
  io.stdout(
    parsed.values.json
      ? `${JSON.stringify(result, null, 2)}\n`
      : `Retired owner rule ${result.ruleId}.\npath: ${result.path}\n${result.commit === "committed" ? `commit: ${result.commitHash}\n` : result.commit === "unknown" ? "commit: unknown (another commit landed at the same moment, or no commit had carried the rule)\n" : ""}`,
  );
  return 0;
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
    throw new CommandUsageError("Instruction withdraw requires one candidate ID.");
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
        : `Withdrew candidate ${candidateId} (${title}); it will not be applied.\nUndo with lervo knowledge instruction withdraw ${candidateId} --restore; restore keeps the newest 64 withdrawals.\n`,
  );
  return 0;
}
