import { asCliResident } from "./cli-resident-record.js";
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { knowledgeHostCycleLine } from "./knowledge-host-cycle-line.js";
import { startHostKnowledgeResidents } from "./knowledge-host-residents.js";
import { residentDecisionComparisonLine } from "./resident-decision-comparison-line.js";
import { residentMemoryCheckLine } from "./resident-memory-check-line.js";
import { residentMemoryGroundLine } from "./resident-memory-ground-line.js";
import {
  applyKnowledgeHostServiceEnvironment,
  readKnowledgeHostServiceConfig,
} from "./knowledge-host-service-config.js";
import {
  knowledgeWorkerFailureLine,
  type HostResidentFailureSubject,
} from "./knowledge-worker-failure.js";
import { untilTerminated } from "./process-termination.js";
import { residentLogConditions } from "./resident-log-conditions.js";
import { recordedRefresh } from "./repository-health-refresh-record.js";
import { residentProjectionProcess } from "./resident-projection-process.js";
import { residentJudgmentProcess } from "./resident-judgment-process.js";
import { slowJudgmentLine } from "./slow-judgment-line.js";
import { slowProjectionLine } from "./slow-projection-line.js";
import { knowledgeHostLogPath } from "./knowledge-host-service.js";
import {
  residentLogStamper,
  stampedTextLine,
  type ResidentLogStamp,
} from "./resident-log-stamp.js";
import { keepServiceLogBounded } from "./service-log-bound.js";
import { readCliPackageVersion } from "./version-command.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";
import { residentActivity } from "@lervo/repository-knowledge-runtime";
import { homedir, loadavg } from "node:os";

const hostUsage =
  "Usage: lervo knowledge worker --watch --host [--provider <claude|codex>] [--config <absolute-path>]\n";

/**
 * `lervo knowledge worker --watch --host [--provider <claude|codex>] [--config <path>]`
 * (ADR-0469, ADR-0470): one resident per repository this host knows that no Node serves,
 * following registrations as they change. `--config` is the managed service's configuration; it
 * fixes the user state directory before any resident starts. Kept apart from the per-repository
 * worker so the generated terminal hook runtime does not bundle host service and activation code.
 */
export async function runHostKnowledgeResidentsCommand(
  args: readonly string[],
  io: { stdout(message: string): void; stderr(message: string): void },
  /** Who and when each log line names; the process's own time, pid and CLI version by default. */
  options: {
    stamp?: () => ResidentLogStamp;
    /** The host's load averages each cycle and failure line reads; `os.loadavg` by default. */
    readLoad?: () => readonly number[];
  } = {},
): Promise<number> {
  // The managed service appends every line, a refused start included, to the host log; launchd
  // restarts a refused start, so each refusal names its own time, process and version too.
  const stamp =
    options.stamp ??
    residentLogStamper({
      now: () => new Date(),
      pid: process.pid,
      readVersion: readCliPackageVersion,
    });
  const refuse = (error: CommandUsageError): number => {
    const stamped = { ...io, stderr: (text: string) => io.stderr(stampedTextLine(stamp(), text)) };
    writeCommandError(stamped, error, { usage: hostUsage });
    return 1;
  };
  const provider = args.includes("--provider") ? args[args.indexOf("--provider") + 1] : undefined;
  if (
    !args.includes("--watch") ||
    (provider !== undefined && provider !== "claude" && provider !== "codex")
  ) {
    return refuse(new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.wrongHostWorkerLine));
  }
  let fallback: "codex" | "claude" | null = provider ?? null;
  let launch: "service" | "manual" = "manual";
  if (args.includes("--config")) {
    const path = args[args.indexOf("--config") + 1];
    const reading = path === undefined ? null : await readKnowledgeHostServiceConfig(path);
    if (reading?.status !== "loaded") {
      return refuse(
        new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.hostConfigurationUnread, {
          code: "knowledge_host_config_invalid",
        }),
      );
    }
    applyKnowledgeHostServiceEnvironment(reading.config);
    fallback = provider ?? reading.config.provider;
    launch = "service";
  }
  // ADR-0555: the launchd service appends output to a log file; the resident keeps it bounded.
  const stopLogBound =
    launch === "service" && process.platform === "darwin"
      ? keepServiceLogBounded(knowledgeHostLogPath(homedir()))
      : () => undefined;
  const activity = residentActivity();
  const conditions = () =>
    residentLogConditions({ readLoad: options.readLoad ?? loadavg, readCycles: activity.read });
  const projections = residentProjectionProcess((slow) =>
    io.stderr(slowProjectionLine(slow, stamp(), conditions())),
  );
  const judgments = residentJudgmentProcess((slow) =>
    io.stderr(slowJudgmentLine(slow, stamp(), conditions())),
  );
  const onFailure = (root: string, error: unknown, subject: HostResidentFailureSubject) =>
    io.stderr(knowledgeWorkerFailureLine(error, root, stamp(), conditions(), subject));
  const stop = startHostKnowledgeResidents({
    activity,
    refreshProjections: recordedRefresh(projections.refresh, (root, error) =>
      onFailure(root, error, "health_refresh_record"),
    ),
    judge: judgments.judge,
    provider: fallback,
    launch,
    onCycle: (root, result, cost) =>
      io.stdout(
        knowledgeHostCycleLine({
          stamp: stamp(),
          repositoryRoot: root,
          result,
          cost,
          readMemory: () => process.memoryUsage(),
          conditions: conditions(),
        }),
      ),
    onMemoryCheck: (root, result) =>
      io.stdout(
        residentMemoryCheckLine({
          stamp: stamp(),
          repositoryRoot: root,
          result,
          conditions: conditions(),
        }),
      ),
    onDecisionComparison: (root, result) =>
      io.stdout(
        residentDecisionComparisonLine({
          stamp: stamp(),
          repositoryRoot: root,
          result,
          conditions: conditions(),
        }),
      ),
    onMemoryGround: (root, result) =>
      io.stdout(
        residentMemoryGroundLine({
          stamp: stamp(),
          repositoryRoot: root,
          result,
          conditions: conditions(),
        }),
      ),
    onFailure,
  });
  try {
    await asCliResident("knowledge_host_worker", untilTerminated);
  } finally {
    stopLogBound();
    await stop();
    projections.stop();
    judgments.stop();
  }
  return 0;
}
