// What the interface's lists read, watched for a session host that asked (core link,
// `changes.watch`): the CLI, another session, or Lervo itself changes a conversation, an agent, or
// a role, and the interface shows it at once instead of at its next reload.
import { agentListingSourcePaths } from "@lervo/agent-workforce";
import { watchFiles } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";
import type { WatchedListName } from "@lervo/session-host-contract";

import { hostedConversationProfilesPath } from "./hosted-conversation-profiles.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { knowledgeEmptyHostSources } from "./repository-knowledge-empty-host.js";

/** A list that may differ from the core's last answer; `projectId` names one project's agents. */
export interface ListChange {
  list: WatchedListName;
  projectId?: string;
}

/** A running watch: `ready` settles once every source is armed, and `stop` ends it. */
export interface ListChangeWatch {
  readonly ready: Promise<void>;
  stop(): void;
}

type Sources = { files: readonly string[]; trees: readonly string[] };

/** Where the lists come from, and how a file is watched; tests replace each. */
export interface ListChangeSources {
  /** The file that names the host's projects; a change to it changes which agents are watched. */
  registry: string;
  /** The other files `workspace.list` reads. */
  workspaces: readonly string[];
  projects(): Promise<readonly { projectId: string; repositoryRoot: string }[]>;
  /** The files and trees one project's `agents.list` reads. */
  agents(repositoryRoot: string): Promise<Sources>;
  /** The files whose change can change one project's `knowledgeEmptyHost` in `repository.list`. */
  knowledge(projectId: string, repositoryRoot: string): readonly string[];
  watch(sources: Sources, notify: () => void): { stop(): void };
  /** How long a burst of writes is gathered into one report. */
  debounceMilliseconds: number;
}

function hostListChangeSources(): ListChangeSources {
  const registry = defaultRepositoryRegistryPath();
  return {
    registry,
    workspaces: [hostedLaunchRecordsPath(), hostedConversationProfilesPath()],
    projects: () => listRegisteredRepositories(registry),
    agents: agentListingSourcePaths,
    knowledge: (projectId, repositoryRoot) => knowledgeEmptyHostSources(projectId, repositoryRoot),
    watch: (sources, notify) => watchFiles(sources.files, notify, undefined, sources.trees),
    debounceMilliseconds: 100,
  };
}

/**
 * Reports each list whose sources change, once per burst: a write lands as several file events,
 * and the first one starts a wait that the rest fall into. It reads nothing but the project
 * registry, and reports the list's name and the project's ID, never a path or what changed.
 *
 * A project that joins or leaves the registry gains or loses its agent watch. A project whose
 * sources cannot be found is left unwatched until the registry changes again; its list then shows
 * a change at the interface's next reload, as before this watch existed.
 */
export function watchListChanges(
  report: (change: ListChange) => void,
  sources: ListChangeSources = hostListChangeSources(),
): ListChangeWatch {
  let stopped = false;
  const waits = new Map<string, NodeJS.Timeout>();
  const gather = (change: ListChange) => {
    const key = `${change.list}:${change.projectId ?? ""}`;
    if (stopped || waits.has(key)) return;
    const wait = setTimeout(() => {
      waits.delete(key);
      report(change);
    }, sources.debounceMilliseconds);
    wait.unref();
    waits.set(key, wait);
  };

  const projects = new Map<string, { repositoryRoot: string; stop(): void }>();
  /** Runs one registry read at a time; a change during a read is followed by one more. */
  let following: Promise<void> | null = null;
  let again = false;
  const followOnce = async () => {
    const registered = await sources.projects().catch(() => null);
    // An unreadable registry keeps the watches it had; its next change reads it again.
    if (registered === null || stopped) return;
    const roots = new Map(registered.map((entry) => [entry.projectId, entry.repositoryRoot]));
    for (const [projectId, watched] of projects) {
      if (roots.get(projectId) === watched.repositoryRoot) continue;
      watched.stop();
      projects.delete(projectId);
    }
    for (const [projectId, repositoryRoot] of roots) {
      if (projects.has(projectId)) continue;
      const read = await sources.agents(repositoryRoot).catch(() => null);
      if (stopped) return;
      if (read === null) continue;
      const watch = sources.watch(read, () => gather({ list: "agents", projectId }));
      // Importing or migrating the store, or the policy moving the knowledge there, changes
      // whether `repository.list` reports this host empty for the project.
      const knowledge = sources.watch(
        { files: sources.knowledge(projectId, repositoryRoot), trees: [] },
        () => gather({ list: "workspaces" }),
      );
      projects.set(projectId, {
        repositoryRoot,
        stop: () => {
          watch.stop();
          knowledge.stop();
        },
      });
    }
  };
  const follow = (): Promise<void> => {
    if (following !== null) {
      again = true;
      return following;
    }
    following = followOnce().finally(() => {
      following = null;
      if (again && !stopped) {
        again = false;
        void follow();
      }
    });
    return following;
  };

  const registry = sources.watch({ files: [sources.registry], trees: [] }, () => {
    gather({ list: "workspaces" });
    void follow();
  });
  const workspaces = sources.watch({ files: sources.workspaces, trees: [] }, () =>
    gather({ list: "workspaces" }),
  );
  return {
    ready: follow(),
    stop: () => {
      stopped = true;
      registry.stop();
      workspaces.stop();
      for (const watched of projects.values()) watched.stop();
      projects.clear();
      for (const wait of waits.values()) clearTimeout(wait);
      waits.clear();
    },
  };
}
