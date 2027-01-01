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

import { listWatchFailures } from "./core-link-list-watch-failures.js";
import { hostedConversationProfilesPath } from "./hosted-conversation-profiles.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import {
  knowledgeEmptyHostSources,
  repositoryKnowledgeEmptyHost,
} from "./repository-knowledge-empty-host.js";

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
  /**
   * One project's `knowledgeEmptyHost` in `repository.list`: the files whose change can change it,
   * and how to read it again. Reading it may itself touch those files, so a change is reported
   * only when the answer differs.
   */
  knowledge(
    projectId: string,
    repositoryRoot: string,
  ): { files: readonly string[]; answer(): Promise<unknown> };
  watch(sources: Sources, notify: () => void): { stop(): void };
  /** How long a burst of writes is gathered into one report. */
  debounceMilliseconds: number;
}

function hostListChangeSources(): ListChangeSources {
  const registry = defaultRepositoryRegistryPath();
  const failed = listWatchFailures((line) => void process.stderr.write(line));
  return {
    registry,
    workspaces: [hostedLaunchRecordsPath(), hostedConversationProfilesPath()],
    projects: () => listRegisteredRepositories(registry),
    agents: agentListingSourcePaths,
    knowledge: (projectId, repositoryRoot) => ({
      files: knowledgeEmptyHostSources(projectId, repositoryRoot),
      answer: () => repositoryKnowledgeEmptyHost(projectId, repositoryRoot),
    }),
    watch: (sources, notify) => watchFiles(sources.files, notify, failed, sources.trees),
    debounceMilliseconds: 100,
  };
}

/**
 * Reports each list whose sources change, once per burst: a write lands as several file events,
 * and the first one starts a wait that the rest fall into. It reads the project registry and,
 * per project, whether this host lacks its knowledge; it reports the list's name and the
 * project's ID, never a path or what changed.
 *
 * A project that joins or leaves the registry gains or loses its agent and knowledge watches. A
 * project whose agent sources cannot be found is left without an agent watch until the registry
 * changes again; its agents then show a change at the interface's next reload, as before this
 * watch existed. Its knowledge watch does not depend on them. Reading the knowledge answer may
 * touch the store's files, so a knowledge change reports `workspaces` only when the answer differs.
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
  // Apart from the agent watches, so a project whose agents cannot be read still follows its
  // knowledge: an import there clears the ADE's notice without a reload.
  const knowledge = new Map<string, { repositoryRoot: string; stop(): void }>();
  const followKnowledge = async (projectId: string, repositoryRoot: string) => {
    const source = sources.knowledge(projectId, repositoryRoot);
    const answer = followAnswer(
      source.answer,
      () => gather({ list: "workspaces" }),
      sources.debounceMilliseconds,
    );
    const watch = sources.watch({ files: source.files, trees: [] }, answer.check);
    knowledge.set(projectId, {
      repositoryRoot,
      stop: () => {
        watch.stop();
        answer.stop();
      },
    });
    await answer.ready;
  };
  /** Runs one registry read at a time; a change during a read is followed by one more. */
  let following: Promise<void> | null = null;
  let again = false;
  const followOnce = async () => {
    const registered = await sources.projects().catch(() => null);
    // An unreadable registry keeps the watches it had; its next change reads it again.
    if (registered === null || stopped) return;
    const roots = new Map(registered.map((entry) => [entry.projectId, entry.repositoryRoot]));
    for (const watches of [projects, knowledge])
      for (const [projectId, watched] of watches) {
        if (roots.get(projectId) === watched.repositoryRoot) continue;
        watched.stop();
        watches.delete(projectId);
      }
    for (const [projectId, repositoryRoot] of roots) {
      if (!knowledge.has(projectId)) await followKnowledge(projectId, repositoryRoot);
      if (stopped) return;
      if (projects.has(projectId)) continue;
      const read = await sources.agents(repositoryRoot).catch(() => null);
      if (stopped) return;
      if (read === null) continue;
      const watch = sources.watch(read, () => gather({ list: "agents", projectId }));
      projects.set(projectId, { repositoryRoot, stop: () => watch.stop() });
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
      for (const watched of [...projects.values(), ...knowledge.values()]) watched.stop();
      projects.clear();
      knowledge.clear();
      for (const wait of waits.values()) clearTimeout(wait);
      waits.clear();
    },
  };
}

const UNREAD = Symbol("unread");

/**
 * Follows an answer that a file watch can only hint at: after each burst of `check` calls it reads
 * the answer again, one read at a time, and calls `changed` only when the answer differs from the
 * last one read. `ready` settles once the first answer is read.
 */
function followAnswer(
  read: () => Promise<unknown>,
  changed: () => void,
  debounceMilliseconds: number,
): { ready: Promise<void>; check(): void; stop(): void } {
  let last: unknown = UNREAD;
  let stopped = false;
  let running = false;
  let again = false;
  let wait: NodeJS.Timeout | null = null;
  const run = async () => {
    running = true;
    try {
      do {
        again = false;
        const next = await read().catch(() => null);
        if (stopped) return;
        if (last !== UNREAD && next !== last) changed();
        last = next;
      } while (again);
    } finally {
      running = false;
    }
  };
  return {
    ready: run(),
    check: () => {
      if (stopped || wait !== null) return;
      wait = setTimeout(() => {
        wait = null;
        if (running) again = true;
        else void run();
      }, debounceMilliseconds);
      wait.unref();
    },
    stop: () => {
      stopped = true;
      if (wait !== null) clearTimeout(wait);
    },
  };
}
