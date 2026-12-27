import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  applyEventWriterActivationPlan,
  EventWriterActivationError,
  eventWriterActivationObservationHash,
  inspectEventWriterCoordinate,
  planEventWriterActivation,
  planEventWriterRollback,
  recoverEventWriterActivation,
  readEventWriterActivationEvidence,
} from "@lervo/project";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { withEventWriterLock } from "./event-writer-lock.js";
import { collectEventReaderActivationEvidence } from "./event-reader-inventory.js";
import type { CliIo } from "./types.js";
import {
  readableEventSchemaVersions,
  writableEventSchemaVersion,
  type ActivatableEventSchemaVersion,
} from "@lervo/event-contract";

const maximumEvidenceBytes = 64 * 1024;

/** The versions `activate` accepts: version 1 needs no activation. */
const activationVersions = readableEventSchemaVersions.filter(
  (version) => version !== writableEventSchemaVersion,
);

export interface EventContractCommandPorts {
  collectEvidence?: typeof collectEventReaderActivationEvidence;
}

export const eventContractUsage = `  lervo event-contract status [--root <path>] [--json]
  lervo event-contract evidence [--root <path>] [--json]
  lervo event-contract activate (--from <path> | --stdin) [--schema-version <${activationVersions[0]}-${activationVersions.at(-1)}>] [--apply <plan-id>] [--root <path>] [--json]
  lervo event-contract rollback [--apply <plan-id>] [--root <path>] [--json]
  lervo event-contract recover [--root <path>] [--json]`;

function publicPlan(plan: Awaited<ReturnType<typeof planEventWriterActivation>>) {
  const {
    desiredContent: _desiredContent,
    activationEvidence: _activationEvidence,
    ...safe
  } = plan;
  return safe;
}

async function readEvidence(
  from: string | undefined,
  useStdin: boolean,
  io: CliIo,
): Promise<unknown> {
  if ((from === undefined) === !useStdin) {
    throw new CommandUsageError("Activation requires exactly one of --from or --stdin.");
  }
  if (useStdin && io.stdin === undefined)
    throw new CommandFailure("standard_input_unavailable", "Standard input is unavailable.");
  const content =
    from === undefined ? await io.stdin!() : await readFile(resolve(io.cwd, from), "utf8");
  if (Buffer.byteLength(content, "utf8") > maximumEvidenceBytes) {
    throw new CommandFailure(
      "activation_evidence_invalid",
      "Activation evidence exceeds the 64 KiB limit.",
    );
  }
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new CommandFailure(
      "activation_evidence_invalid",
      "Activation evidence must be valid JSON.",
      {},
      { cause: error },
    );
  }
}

function formatStatus(status: Awaited<ReturnType<typeof inspectEventWriterCoordinate>>): string {
  return `Event writer: schema version ${status.coordinate.selectedEventSchemaVersion}\n  Source: ${status.source}\n  Coordinate: .lervo/data/event-contract.json\n`;
}

export async function runEventContractCommand(
  args: string[],
  io: CliIo,
  ports: EventContractCommandPorts = {},
): Promise<number> {
  try {
    const collectEvidence = ports.collectEvidence ?? collectEventReaderActivationEvidence;
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        from: { type: "string" },
        stdin: { type: "boolean" },
        apply: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        "schema-version": { type: "string" },
      },
    });
    if (parsed.values.help) {
      io.stdout(`${eventContractUsage}\n`);
      return 0;
    }
    if (parsed.positionals.length !== 1)
      throw new CommandUsageError("Specify one event-contract action.");
    const action = parsed.positionals[0];
    const selectedVersion = parsed.values["schema-version"] ?? "2";
    if (
      !activationVersions.map(String).includes(selectedVersion) ||
      (parsed.values["schema-version"] !== undefined && action !== "activate")
    ) {
      throw new CommandUsageError(
        `--schema-version accepts ${activationVersions.join(", ")} for activation only.`,
      );
    }
    const targetEventSchemaVersion = Number(selectedVersion) as ActivatableEventSchemaVersion;
    const repositoryRoot = resolve(io.cwd, parsed.values.root ?? ".");
    if (action === "status") {
      if (parsed.values.from || parsed.values.stdin || parsed.values.apply) {
        throw new CommandUsageError("Status does not accept activation options.");
      }
      const status = await inspectEventWriterCoordinate(repositoryRoot);
      io.stdout(parsed.values.json ? `${JSON.stringify(status, null, 2)}\n` : formatStatus(status));
      return 0;
    }
    if (action === "evidence") {
      if (parsed.values.from || parsed.values.stdin || parsed.values.apply) {
        throw new CommandUsageError("Evidence does not accept activation options.");
      }
      const evidence = await collectEvidence({ repositoryRoot });
      io.stdout(`${JSON.stringify(evidence, null, 2)}\n`);
      return 0;
    }
    if (action === "activate") {
      const evidence = await readEvidence(parsed.values.from, parsed.values.stdin === true, io);
      const suppliedEvidence = readEventWriterActivationEvidence(evidence);
      // ADR-0694: the readers are gathered from the Node registry every time, whatever the
      // project's `hubSyncEnabled` says, so supplied evidence can never skip a registered Node.
      const currentEvidence = await collectEvidence({ repositoryRoot });
      if (
        eventWriterActivationObservationHash(suppliedEvidence) !==
        eventWriterActivationObservationHash(currentEvidence)
      ) {
        throw new EventWriterActivationError(
          "event_writer_plan_stale",
          "The supplied reader evidence differs from the current authoritative inventory.",
        );
      }
      const plan = await planEventWriterActivation({
        repositoryRoot,
        evidence: suppliedEvidence,
        targetEventSchemaVersion,
      });
      if (parsed.values.apply === undefined) {
        io.stdout(`${JSON.stringify(publicPlan(plan), null, 2)}\n`);
        return plan.status === "blocked" ? 1 : 0;
      }
      const approval = parsed.values.apply;
      const receipt = await withEventWriterLock(repositoryRoot, () =>
        applyEventWriterActivationPlan({
          plan,
          approval,
          currentEvidence,
        }),
      );
      io.stdout(`${JSON.stringify(receipt, null, 2)}\n`);
      return 0;
    }
    if (action === "rollback") {
      if (parsed.values.from || parsed.values.stdin) {
        throw new CommandUsageError("Rollback does not accept activation evidence.");
      }
      const plan = await planEventWriterRollback(repositoryRoot);
      if (parsed.values.apply === undefined) {
        io.stdout(`${JSON.stringify(publicPlan(plan), null, 2)}\n`);
        return 0;
      }
      const approval = parsed.values.apply;
      const receipt = await withEventWriterLock(repositoryRoot, () =>
        applyEventWriterActivationPlan({ plan, approval }),
      );
      io.stdout(`${JSON.stringify(receipt, null, 2)}\n`);
      return 0;
    }
    if (action === "recover") {
      if (parsed.values.from || parsed.values.stdin || parsed.values.apply) {
        throw new CommandUsageError("Recover does not accept activation options.");
      }
      const result = await withEventWriterLock(repositoryRoot, () =>
        recoverEventWriterActivation(repositoryRoot),
      );
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    throw new CommandUsageError("The event-contract action is invalid.");
  } catch (error) {
    writeCommandError(io, error, { usage: eventContractUsage });
    return 1;
  }
}
