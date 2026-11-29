import type { NodeFleetServiceManager } from "@lervo/repository-registry";

/** The exact service-manager arguments of one guarded Node service operation. */
export function nodeServiceArgs(input: {
  action: "install" | "upgrade" | "rollback" | "remove";
  manager: NodeFleetServiceManager;
  instance: string;
  definition: string;
  executable: string;
  config: string;
  pathDirectories: readonly string[];
  previousDefinition?: string;
  configurationSource?: string;
}): string[] {
  return [
    "--action",
    input.action,
    "--manager",
    input.manager,
    "--runtime",
    "node",
    "--instance",
    input.instance,
    "--definition",
    input.definition,
    ...(input.previousDefinition === undefined
      ? []
      : ["--previous-definition", input.previousDefinition]),
    "--executable",
    input.executable,
    ...(input.pathDirectories.length === 0
      ? []
      : ["--path-directories", input.pathDirectories.join(":")]),
    "--config",
    input.config,
    ...(input.configurationSource === undefined
      ? []
      : ["--configuration-source", input.configurationSource]),
    "--write",
  ];
}
