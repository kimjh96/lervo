// The package exports this module alone as `./no-capability-json`, so the knowledge compiler's
// composition reaches the Claude CLI translation without loading the Agent SDK.
import { join } from "node:path";

import {
  instructedSystemPrompt,
  type NoCapabilityInstructedJsonRunRequest,
  type NoCapabilityJsonInvocation,
  type NoCapabilityJsonInvocationStrategy,
} from "@lervo/adapter-contract";

import { claudeHostedModels } from "./hosted-models.js";
import {
  assertClaudeAdmissionResponse,
  claudeNoCapabilityModelIds,
  claudeNoCapabilityUsage,
  parseClaudeNoCapabilityOutput,
} from "./no-capability-json-output.js";

/** Print mode with every built-in tool, MCP server, customization, and session store disabled. */
function claudeNoCapabilityArguments(): string[] {
  return [
    "--print",
    "--output-format",
    "json",
    "--input-format",
    "text",
    "--tools",
    "",
    "--safe-mode",
    "--disable-slash-commands",
    "--strict-mcp-config",
    "--mcp-config",
    '{"mcpServers":{}}',
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--no-chrome",
    "--permission-mode",
    "dontAsk",
  ];
}

/**
 * Claude Code marks the end of the system prompt for its cache, so what stands there is read again
 * by the next run and what stands in stdin is not. A shared context is long, and other processes
 * can read arguments, so it goes through a file.
 */
function systemPromptRun(
  request: NoCapabilityInstructedJsonRunRequest,
): NoCapabilityJsonInvocation {
  const content = instructedSystemPrompt(request);
  if (content === undefined) return { arguments: [], files: [] };
  if (request.sharedContext === undefined)
    return { arguments: ["--system-prompt", content], files: [] };
  const path = join(request.workingDirectory, "system-prompt.txt");
  return { arguments: ["--system-prompt-file", path], files: [{ path, content }] };
}

// Canonical JSON (sorted keys) of the admission request.
const ADMISSION_REQUEST = JSON.stringify({
  instruction: 'Return exactly {"ok":true}. You have no tools. Do not request or use tools.',
  task: "provider_cli_admission_probe",
});

export const claudeNoCapabilityJsonInvocationStrategy: NoCapabilityJsonInvocationStrategy = {
  provider: "claude",
  disabledCapabilities: ["all-built-in-tools", "all-mcp", "all-customizations"],
  usageSemanticsId: "claude.print-json.model-usage.v1",
  fastModel: claudeHostedModels.fast.model,
  balancedModel: claudeHostedModels.balanced.model,
  strongModel: claudeHostedModels.strong.model,
  admission: {
    kind: "model_call",
    arguments: claudeNoCapabilityArguments(),
    stdin: ADMISSION_REQUEST,
    usage: claudeNoCapabilityUsage,
    assertAdmitted: assertClaudeAdmissionResponse,
  },
  instructedRun: (request) => {
    const systemPrompt = systemPromptRun(request);
    return {
      arguments: [
        ...claudeNoCapabilityArguments(),
        ...(request.reasoningEffort === undefined ? [] : ["--effort", request.reasoningEffort]),
        ...systemPrompt.arguments,
        "--json-schema",
        request.responseSchema.requested,
        ...(request.model === undefined ? [] : ["--model", request.model]),
      ],
      files: systemPrompt.files,
    };
  },
  documentNormalizationRun: (request) => ({
    arguments: [
      ...claudeNoCapabilityArguments(),
      "--json-schema",
      request.responseSchema.requested,
      "--system-prompt",
      request.instruction,
      ...(request.model === undefined ? [] : ["--model", request.model]),
    ],
    files: [],
  }),
  parseRun: (stdout) => {
    const result = parseClaudeNoCapabilityOutput(stdout);
    return {
      result,
      usage: claudeNoCapabilityUsage(stdout),
      observedModelIds: claudeNoCapabilityModelIds(stdout),
    };
  },
  isNativeFailureEvent: (event) => event.type === "result" && event.is_error === true,
};
