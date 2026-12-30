import { resolve } from "node:path";

import {
  createTraceCapabilitiesReport,
  createTracePage,
  createTraceReport,
  createWorkExecutionReport,
} from "@lervo/diagnostics";

import { writeCommandError } from "./command-error-output.js";
import {
  formatTracePageReport,
  formatTraceReport,
  formatWorkExecutionReport,
} from "./trace-format.js";
import { parseTraceCommandOptions, traceUsage } from "./trace-options.js";
import { openRecordedStorage } from "./recorded-storage.js";
import type { CliIo, CliServices } from "./types.js";
import {
  formatDeliberationTrace,
  inspectManagedDeliberation,
  maximumDeliberationTraceEvents,
} from "./deliberation-inspection.js";

export async function runTraceCommand(
  args: string[],
  io: CliIo,
  services: Pick<CliServices, "openExistingProjectStorage">,
): Promise<number> {
  let options;
  try {
    options = parseTraceCommandOptions(args);
  } catch (error) {
    writeCommandError(io, error, { usage: traceUsage });
    return 1;
  }
  if (options.help) {
    io.stdout(`${traceUsage}\n`);
    return 0;
  }
  if (options.request.kind === "capabilities") {
    io.stdout(
      `${JSON.stringify(
        {
          ...createTraceCapabilitiesReport(),
          deliberationDiagnostics: {
            supported: true,
            reportSchemaVersion: 1,
            maximumEventCount: maximumDeliberationTraceEvents,
            selector: "deliberation-id",
          },
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }
  let storage;
  try {
    storage = await openRecordedStorage(resolve(io.cwd, options.root ?? "."), services);
    if (options.request.kind === "deliberation") {
      const report = await inspectManagedDeliberation({
        storage,
        deliberationId: options.request.deliberationId,
      });
      io.stdout(
        options.json ? `${JSON.stringify(report, null, 2)}\n` : formatDeliberationTrace(report),
      );
    } else if (options.request.kind === "work") {
      const report = createWorkExecutionReport({
        projectId: storage.manifest.projectId,
        events: storage.events,
        workId: options.request.workId,
      });
      io.stdout(
        options.json ? `${JSON.stringify(report, null, 2)}\n` : formatWorkExecutionReport(report),
      );
    } else if (options.request.kind === "full") {
      const report = createTraceReport({
        projectId: storage.manifest.projectId,
        events: storage.events,
        selector: options.request.selector,
      });
      io.stdout(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatTraceReport(report));
    } else {
      const report =
        options.request.kind === "cursor"
          ? createTracePage({
              projectId: storage.manifest.projectId,
              events: storage.events,
              cursor: options.request.cursor,
            })
          : createTracePage({
              projectId: storage.manifest.projectId,
              events: storage.events,
              selector: options.request.selector,
              ...(options.request.limit === undefined ? {} : { limit: options.request.limit }),
              ...(options.request.eventTypes === undefined
                ? {}
                : { eventTypes: options.request.eventTypes }),
            });
      io.stdout(
        options.json ? `${JSON.stringify(report, null, 2)}\n` : formatTracePageReport(report),
      );
    }
    return 0;
  } catch (error) {
    writeCommandError(io, error, {
      prefix: "Could not inspect the run record. ",
      fallbackCode: "trace_failed",
    });
    return 1;
  } finally {
    await storage?.close().catch(() => undefined);
  }
}

export { formatTracePageReport, formatTraceReport, formatWorkExecutionReport, traceUsage };
