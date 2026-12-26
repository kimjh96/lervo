import { resolve } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import type { ProblemQuestion, WorkRecord } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import { noteFinishedConversations } from "./conversation-finished.js";
import { writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";
import { callerOfWork } from "./work-caller.js";
import {
  askedWordsOf,
  checkWorkArguments,
  nextStepsOf,
  parseWorkArguments,
  splitProgram,
  workUsage,
  WorkUsageError,
} from "./work-command-arguments.js";
import {
  change,
  itemOf,
  turnItemOf,
  type BeforeMove,
  type Context,
  type MoveAction,
} from "./work-command-moves.js";
import { answerJson, changeAnswer, movedUpTo, ownWorkText } from "./work-command-text.js";
import { heldTarget } from "./work-held-target.js";
import { installedCheckOf, installedItemOf } from "./work-installed-item.js";
import { installedWorkPorts, runInstalledWork } from "./work-installed-command.js";
import { runTestedWork, testedWorkPorts } from "./work-tested-command.js";
import { runCheckOf, runItemOf, type WorkRunAction } from "./work-run-subject.js";
import { refusalFailure } from "./work-done-landed.js";
import { answerOfReturn, answersOf, keepAnswerWords } from "./work-answer-words.js";
import { checkLessonOfMove } from "./work-lesson-first.js";
import { nextAnswer } from "./work-next-steps.js";
import { ownWork } from "./work-own-records.js";
import { delegateToList } from "./work-owner-delegate.js";
import { readProblemAnswers } from "./work-problem-answers.js";
import { problemsOf } from "./work-problem-reason.js";
import { keepBesideMove } from "./work-beside-move.js";
import { keepQuestionWords, questionsOf } from "./work-question-words.js";
import { reasonOfReturn } from "./work-return-reason.js";
import {
  judgeWorkRoleChecks,
  roleCheckSubject,
  workRoleCheckPorts,
  type WorkRoleChecks,
} from "./work-role-checks.js";
import { pendingRulePoints } from "./work-rule-point-results.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { answerWait, isWaitRefused, type StartRunner } from "./work-wait.js";
import { runWaitEndProcess } from "./work-wait-end.js";
import { workWordsDirectory } from "./work-words-store.js";

/** `lervo work` (ADR-0700): what the calling agent does to work records. Text says the rest. */
export async function runWorkCommand(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
  startRunner?: StartRunner,
): Promise<number> {
  // The end the runner of a wait asks for (ADR-0730), and no command an agent types.
  if (args[0] === "wait-end" && args.length === 2) return runWaitEndProcess(args[1]!);
  const { head, program } = splitProgram(args);
  const json = head.includes("--json");
  try {
    const { values, positionals } = parseWorkArguments(head);
    const [action, item] = positionals;
    checkWorkArguments(action, positionals, values);
    // With --json, stderr stays empty: what a text caller is told on stderr, such as that a
    // worktree keeps its own store, goes into the answer's `warnings` instead.
    const warnings: string[] = [];
    const warn = json ? (line: string) => void warnings.push(line.trim()) : io.stderr;
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."), undefined, warn);
    const caller = await callerOfWork(environment, roots);
    const storage = await openProjectStorage(roots.evidenceRoot);
    try {
      const context: Context = {
        storage,
        repositoryRoot: roots.evidenceRoot,
        caller,
        values,
        item: action === "next" ? undefined : item,
        next: nextStepsOf(action!, positionals, values),
        now: new Date(),
        environment,
        executedBy: await caller.executedBy(),
        misses: new Map(),
        rulePoints: pendingRulePoints(),
      };
      if (action === "list") {
        io.stdout(await answerList(context, warn, json ? warnings : null));
        return 0;
      }
      if (program.length > 0 && action !== "wait" && action !== "installed" && action !== "tested")
        throw new WorkUsageError(`${action} takes no program after --.`);
      if (action === "installed") return await answerInstalled(context, program, io, environment);
      if (action === "tested") return await answerTested(context, program, io, environment);
      if (action === "wait") {
        const answer = await answerWait(
          {
            storage,
            root: roots.evidenceRoot,
            agent: caller.agent,
            itemId: itemOf(context, readWorkLedger(storage)),
            values,
            program,
            cwd: io.cwd,
            now: context.now,
            executedBy: context.executedBy,
            ...(startRunner === undefined ? {} : { startRunner }),
          },
          json,
          warnings,
        ).catch((error: unknown) => {
          throw isWaitRefused(error) ? refusalFailure(error.move, context.misses) : error;
        });
        io.stdout(answer);
        return 0;
      }
      // A lesson that cannot be kept refuses the whole command before anything changes, so the
      // agent can run it again with what was missing (pli_dcb45a59).
      await checkLessonOfMove(context, roots, action!, (ledger) => turnItemOf(context, ledger));
      // pli_d1c21572: a return that answers another agent's question says the answer, checked first.
      const before = action === "return" ? readWorkLedger(storage) : null;
      const answering = before === null ? null : (context.item ?? turnItemOf(context, before));
      const answer =
        answering === null ? null : answerOfReturn(before!, answering, caller.agent, values.answer);
      // ADR-0895: a return that sends a result back says why, checked here for the same reason.
      const reason =
        answering === null ? null : reasonOfReturn(before!, answering, caller.agent, values);
      // Its words are kept before the move is written, so no reader sees the answer without them.
      const at = context.now.toISOString();
      // pli_eb6c143a: so are a question's.
      const asked = action === "ask" ? askedWordsOf(values) : null;
      let unkept = "";
      const keepWords: BeforeMove | undefined =
        answer === null && asked === null
          ? undefined
          : async (planned) => {
              const input = { move: planned, by: caller.agent, at };
              unkept =
                asked === null
                  ? await keepAnswerWords(answer, input, environment)
                  : await keepQuestionWords(asked, input, readWorkLedger(storage), environment);
            };
      const move = await change(context, action as MoveAction, keepWords);
      if (!move.ok) throw refusalFailure(move, context.misses);
      if (action === "next") {
        io.stdout(nextAnswer(json, context.next ?? [], readWorkLedger(storage), warnings));
        return 0;
      }
      const ledger = readWorkLedger(storage);
      const record = ledger.records.get(move.itemId)!;
      // A requester's `done` accepts the worker's result; the worker's own `done` wrote its memory.
      const accepted =
        action === "done" &&
        record.worker.kind === "agent" &&
        record.worker.agentId !== caller.agent.agentId;
      const returned =
        reason === null ? null : { reason, record: before!.records.get(move.itemId)! };
      const beside = await keepBesideMove(
        context,
        roots,
        { ledger, record, move, returned },
        environment,
      );
      const roleChecks = await judgedRoleChecks(action!, move, ledger, record, roots.evidenceRoot);
      const notes = [...beside, unkept].filter((line) => line !== "");
      if (json) warnings.push(...notes);
      // A note that fails is made up by the next change; the change itself is written.
      await noteFinishedConversations(storage.manifest.projectId, ledger, environment).catch(
        () => undefined,
      );
      io.stdout(
        changeAnswer({
          json,
          action: action as MoveAction,
          changed: move.events.length > 0,
          record,
          accepted,
          question: ledger.questions.has(record.itemId),
          memoryMiss: null,
          movedUpTo: movedUpTo(move.events, move.itemId),
          heldTarget: heldTarget(ledger, record, caller.agent.agentId, context.now.toISOString()),
          forOwner: move.events.length > 0 && ledger.forOwner.has(record.itemId),
          roleChecks,
          warnings,
        }),
      );
      if (!json) for (const line of notes) io.stdout(`${line}\n`);
      return 0;
    } finally {
      await storage.close();
    }
  } catch (error) {
    // Every refusal leaves through here, so `--json` always gets one error envelope on stdout.
    if (!json && error instanceof WorkUsageError) io.stderr(`${error.message}\n${workUsage}\n`);
    else writeCommandError(io, error, { json });
    return 1;
  }
}

/**
 * The caller's own work, with the answers it was given, what it is asked, and the problems standing on
 * it; `warnings` is null for a text caller.
 */
async function answerList(
  { storage, repositoryRoot, caller, environment }: Context,
  warn: (line: string) => void,
  warnings: readonly string[] | null,
): Promise<string> {
  const ledger = readWorkLedger(storage);
  const delegate = await delegateToList(repositoryRoot, caller.agent.agentId, warn);
  const own = ownWork(ledger, caller.agent, delegate);
  // pli_d1c21572: an answer to the agent's question is read with the record it answered.
  // All are read where this command keeps them: its environment's host, not the process's.
  const words = workWordsDirectory(environment);
  const answers = await answersOf(ledger, own.move, words);
  const questions = await questionsOf(ledger, [...own.move, ...own.ownerHeld], words);
  const askGit = (questions: readonly ProblemQuestion[]) =>
    readProblemAnswers(repositoryRoot, questions);
  const problems = await problemsOf(ledger, own.move, caller.agent, askGit, words);
  return warnings === null
    ? ownWorkText(own, caller.agent, answers, questions, problems)
    : answerJson({ ...own, answers, questions, problems }, warnings);
}

/** ADR-0851: runs the installed CLI for the work, and exits as the run did. */
async function answerInstalled(
  context: Context,
  program: readonly string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv,
): Promise<number> {
  const work = installedItemOf(context, readWorkLedger(context.storage), program);
  const root = context.repositoryRoot;
  const input = {
    root,
    agentId: context.caller.agent.agentId,
    itemId: work.itemId,
    checkId: await installedCheckOf(work, context.values.check!, workRoleCheckPorts(root)),
    program,
  };
  const { run, text } = await runInstalledWork(input, installedWorkPorts(io.cwd, environment));
  io.stdout(text);
  return run.exitCode ?? 1;
}

const TESTED_ACTION: WorkRunAction = {
  action: "tested",
  category: "tests",
  program: "the program",
};

/** ADR-0859: runs the program on the caller's checkout for the work, and exits as the run did. */
async function answerTested(
  context: Context,
  program: readonly string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv,
): Promise<number> {
  const work = runItemOf(TESTED_ACTION, context, readWorkLedger(context.storage), program);
  const root = context.repositoryRoot;
  const checkId = context.values.check!;
  const input = {
    root,
    agentId: context.caller.agent.agentId,
    itemId: work.itemId,
    checkId: await runCheckOf(TESTED_ACTION, work, checkId, workRoleCheckPorts(root)),
    program,
  };
  const { run, text } = await runTestedWork(input, testedWorkPorts(io.cwd, environment));
  io.stdout(text);
  return run.exitCode ?? 1;
}

/** ADR-0846: the checks of the worker's role the move judges, when `roleCheckSubject` names any. */
async function judgedRoleChecks(
  action: string,
  move: Parameters<BeforeMove>[0],
  ledger: ReturnType<typeof readWorkLedger>,
  record: WorkRecord,
  root: string,
): Promise<WorkRoleChecks | null> {
  const subject = roleCheckSubject(ledger, record, { action, written: move.events.length > 0 });
  return subject === null ? null : judgeWorkRoleChecks(subject, workRoleCheckPorts(root));
}
