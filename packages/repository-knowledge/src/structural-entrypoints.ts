// The entrypoints of a repository, README.md and AGENTS.md: its own stay as they are, and one it
// lacks gets a generated starting point.
import { repositoryInstructionPaths } from "./document-layout.js";
import { repositoryInstructionRouteBlock } from "./instruction-routes.js";
import type { RepositoryPublicationMessages } from "./publication-language.js";
import type { DesiredOutput } from "./structural-outputs.js";
import type {
  KnowledgeMigrationPlan,
  RepositoryEntrypointDisposition,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
} from "./types.js";

/** What the plan does with each entrypoint: a user's own stays, an absent one can be generated. */
export function entrypointDispositions(input: {
  scan: Pick<RepositoryKnowledgeScan<RepositorySourceUnitIdentity>, "sources">;
  generatedPaths: ReadonlySet<string>;
}): KnowledgeMigrationPlan["entrypoints"] {
  const sourcePaths = new Set(input.scan.sources.map((source) => source.path));
  const disposition = (
    path: RepositoryEntrypointDisposition["path"],
    audience: RepositoryEntrypointDisposition["audience"],
    missingAction: RepositoryEntrypointDisposition["action"],
  ): RepositoryEntrypointDisposition =>
    sourcePaths.has(path)
      ? {
          path,
          audience,
          status: "present",
          action: "preserve_user",
          reason: "Existing user-owned bytes are never rewritten by structural migration.",
        }
      : input.generatedPaths.has(path)
        ? {
            path,
            audience,
            status: "present_generated",
            action: missingAction,
            reason:
              "The current bytes are a recorded Lervo generation and may be refreshed deterministically.",
          }
        : {
            path,
            audience,
            status: "missing",
            action: missingAction,
            reason:
              missingAction === "provider_bridge_required"
                ? "Provider entrypoints are created only through an explicit, profiled bridge plan."
                : "The canonical entrypoint is absent, so migration can create a bounded generated starting point.",
          };
  return {
    readme: disposition("README.md", "human", "create_generated"),
    agents: disposition("AGENTS.md", "agent", "create_generated"),
    claude: disposition("CLAUDE.md", "provider_agent", "provider_bridge_required"),
  };
}

/** The AGENTS.md route block for the scanned instructions and skills. */
function instructionRouteBlockOf(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  rulesInStore: boolean,
): string {
  return repositoryInstructionRouteBlock({
    rulesInStore,
    instructions: scan.sources.flatMap((source) =>
      source.status === "included" &&
      source.content !== undefined &&
      source.path.startsWith("docs/instructions/") &&
      source.path.endsWith(".md")
        ? [{ path: source.path, instructionPaths: repositoryInstructionPaths(source.content) }]
        : [],
    ),
    skills: scan.sources.flatMap((source) =>
      source.status === "included" &&
      source.path.startsWith(".agents/skills/") &&
      source.path.endsWith("/SKILL.md")
        ? [{ path: source.path }]
        : [],
    ),
  });
}

/** The entrypoints a plan writes: each one that the repository does not have as its own. */
export function entrypointOutputs(input: {
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  entrypoints: KnowledgeMigrationPlan["entrypoints"];
  projectName: string;
  rulesInStore: boolean;
  messages: RepositoryPublicationMessages;
  indexPath: string;
}): Array<Omit<DesiredOutput, "contentHash">> {
  return [
    ...(input.entrypoints.readme.action === "create_generated"
      ? [
          {
            path: "README.md",
            mediaType: "text/markdown" as const,
            content: [
              "<!-- lervo:generated repository-entrypoint-v1 -->",
              `# ${input.projectName}`,
              "",
              input.messages.generatedReadmeSummary,
              "",
              `## ${input.messages.readmeStartHeading}`,
              "",
              `- ${input.messages.repositoryKnowledgeEntry(input.indexPath)}`,
              ...input.messages.readmeRules.map((rule) => `- ${rule}`),
              "",
            ].join("\n"),
          },
        ]
      : []),
    ...(input.entrypoints.agents.action === "create_generated"
      ? [
          {
            path: "AGENTS.md",
            mediaType: "text/markdown" as const,
            content: [
              "<!-- lervo:generated repository-agent-entrypoint-v1 -->",
              `# ${input.messages.agentsTitle}`,
              "",
              input.messages.generatedAgentsPurpose,
              "",
              `- ${input.messages.agentKnowledgeEntry(input.indexPath)}`,
              ...input.messages.agentRules.map((rule) => `- ${rule}`),
              "",
              instructionRouteBlockOf(input.scan, input.rulesInStore).trimEnd(),
              "",
            ].join("\n"),
          },
        ]
      : []),
  ];
}
