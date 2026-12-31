// What agents handed Lervo to wait for (ADR-0730), as the conversation list shows it: a command Lervo
// runs for an agent is the agent's work, which runs though its session rests (pli_c11f48b5). The
// looks at the work records say what holds, so a list reads no records of its own.
import { heldHandedWaits, type HeldHandedWait, type WorkLedger } from "@lervo/repository-knowledge";
import type { RepositoryRegistration } from "@lervo/repository-registry";
import { MAXIMUM_SESSION_WAITS, type SessionWait } from "@lervo/session-host-contract";

import type { WorkspaceSummary } from "./workspace-list-service.js";

/** The waits that hold in every repository served, as the last look at each read them. */
export class HandedWaits {
  private readonly held = new Map<string, readonly HeldHandedWait[]>();
  private readonly followers = new Set<() => void>();
  /** The repositories the last look listed, or null before one did. */
  private served: ReadonlySet<string> | null = null;
  /** Whether the last list was answered before every repository served was read. */
  private answeredLacking = false;

  /**
   * A look listed the repositories. One that is gone, such as a folder that moved, shows nothing:
   * no look reads it again, so its waits would never end. What was read of it stays for its return,
   * since a repository that rests is not read again until its records change (ADR-0980).
   */
  among(roots: readonly string[]): void {
    this.changing(() => {
      this.served = new Set(roots);
    });
  }

  /**
   * A look read the repository's records. The followers hear a change alone, and that a repository
   * a list was answered without is read now, also when nothing holds in it.
   */
  read(root: string, ledger: WorkLedger): void {
    const awaited = this.answeredLacking && !this.held.has(root);
    this.changing(() => this.held.set(root, heldHandedWaits(ledger)), awaited);
  }

  /** Calls `changed` whenever what holds changes, until the answer is called. */
  follow(changed: () => void): () => void {
    this.followers.add(changed);
    return () => void this.followers.delete(changed);
  }

  /** Whether a repository served was not read yet, as after a start or while its records do not read. */
  lacks(): boolean {
    return this.served === null || [...this.served].some((root) => !this.held.has(root));
  }

  /**
   * The list with each session's waits, the earliest deadline first. A session of a repository that
   * was not read yet says so (`waitsUnread`): without that, a core that just started told the app
   * that nobody waits, and the marks of agents whose commands ran went out for about 20 seconds
   * (pli_93691775). `repositories` name the projects' folders, which matter only while one `lacks`.
   */
  shownIn(
    workspaces: readonly WorkspaceSummary[],
    repositories: readonly Pick<RepositoryRegistration, "projectId" | "repositoryRoot">[],
  ): WorkspaceSummary[] {
    this.answeredLacking = this.lacks();
    const unread = this.answeredLacking ? this.unreadProjects(repositories) : NO_PROJECTS;
    const all = this.holding();
    if (all.length === 0 && !this.answeredLacking) return [...workspaces];
    const byWorker = new Map<string, SessionWait[]>();
    for (const wait of all) {
      const key = workerKey(wait.agent.workspaceId, wait.agent.agentId);
      byWorker.set(key, [...(byWorker.get(key) ?? []), shown(wait)]);
    }
    return workspaces.map((workspace) => ({
      ...workspace,
      ...(workspace.sessions === undefined
        ? {}
        : {
            sessions: workspace.sessions.map((session) => {
              if (unread === "all" || unread.has(workspace.projectId))
                return { ...session, waitsUnread: true as const };
              const waits = byWorker.get(workerKey(workspace.workspaceId, session.agentId)) ?? [];
              if (waits.length === 0) return session;
              return { ...session, waits: waits.slice(0, MAXIMUM_SESSION_WAITS) };
            }),
          }),
    }));
  }

  /**
   * The projects whose records no look has read: all of them before the first look, and one whose
   * folder moved after it, which the next look lists.
   */
  private unreadProjects(
    repositories: readonly Pick<RepositoryRegistration, "projectId" | "repositoryRoot">[],
  ): ReadonlySet<string> | "all" {
    if (this.served === null) return "all";
    return new Set(
      repositories.flatMap(({ projectId, repositoryRoot }) =>
        this.held.has(repositoryRoot) ? [] : [projectId],
      ),
    );
  }

  private holding(): HeldHandedWait[] {
    return [...this.held]
      .filter(([root]) => this.served?.has(root) !== false)
      .flatMap(([, waits]) => waits);
  }

  private changing(change: () => void, awaited = false): void {
    const last = JSON.stringify(this.holding());
    change();
    if (awaited || JSON.stringify(this.holding()) !== last)
      for (const changed of this.followers) changed();
  }
}

const NO_PROJECTS: ReadonlySet<string> = new Set();

const workerKey = (workspaceId: string, agentId: string): string => `${workspaceId} ${agentId}`;

const shown = ({ itemId, title, on, since, until }: HeldHandedWait): SessionWait => ({
  itemId,
  title,
  on,
  since,
  until,
});
