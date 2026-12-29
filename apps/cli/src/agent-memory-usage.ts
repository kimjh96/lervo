import { agentMemoryUsage } from "./agent-memory-command.js";
import { agentMemoryPromoteUsage } from "./agent-memory-promote-command.js";
import { agentMemoryReadUsage } from "./agent-memory-read-command.js";
import { agentMemoryReportUsage } from "./agent-memory-report-command.js";

/** Every `lervo agent memory` action's usage. */
export const agentMemoryActionsUsage = [
  agentMemoryUsage,
  agentMemoryReadUsage,
  agentMemoryReportUsage,
  agentMemoryPromoteUsage,
].join("\n");
