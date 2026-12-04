import { ClaudeAdapter } from "@lervo/adapter-claude";
import { CodexAdapter } from "@lervo/adapter-codex";
import type { ProviderAdapter, ProviderLoginContext } from "@lervo/adapter-contract";

import type { ProviderOutputSchema } from "@lervo/schemas";

export function createNodeProviderAdapter(input: {
  loginContext?: ProviderLoginContext;
  provider: "codex" | "claude";
  repositoryRoot: string;
  resolveArtifact: (uri: string) => Promise<Uint8Array>;
  executable?: string;
  model?: string;
  reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max";
  requestTimeoutMs?: number;
  structuredOutputSchema?: ProviderOutputSchema;
}): ProviderAdapter {
  return input.provider === "codex"
    ? new CodexAdapter({
        ...(input.loginContext === undefined ? {} : { loginContext: input.loginContext }),
        repositoryRoot: input.repositoryRoot,
        resolveArtifact: input.resolveArtifact,
        ...(input.executable === undefined ? {} : { executable: input.executable }),
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
        ...(input.requestTimeoutMs === undefined
          ? {}
          : { requestTimeoutMs: input.requestTimeoutMs }),
        ...(input.structuredOutputSchema === undefined
          ? {}
          : { structuredOutputSchema: input.structuredOutputSchema }),
      })
    : new ClaudeAdapter({
        ...(input.loginContext === undefined ? {} : { loginContext: input.loginContext }),
        repositoryRoot: input.repositoryRoot,
        resolveArtifact: input.resolveArtifact,
        ...(input.executable === undefined ? {} : { executable: input.executable }),
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
        ...(input.requestTimeoutMs === undefined
          ? {}
          : { requestTimeoutMs: input.requestTimeoutMs }),
        ...(input.structuredOutputSchema === undefined
          ? {}
          : { structuredOutputSchema: input.structuredOutputSchema }),
      });
}
