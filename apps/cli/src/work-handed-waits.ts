// What agents handed Lervo to wait for (ADR-0730), as the conversation list shows it: a command Lervo
// runs for an agent is the agent's work, which runs though its session rests (pli_c11f48b5). The
// looks at the work records say what holds, so a list reads no records of its own.
import { heldHandedWaits, type HeldHandedWait, type WorkLedger } from "@lervo/repository-knowledge";
import { MAXIMUM_SESSION_WAITS, type SessionWait } from "@lervo/session-host-contract";

import type { WorkspaceSummary } from "./workspace-list-service.js";

/** The waits that hold in every repository served, as the last look at each read them. */
export class HandedWaits {
  private readonly held = new Map<string, readonly HeldHandedWait[]>();
  private readonly followers = new Set<() => void>();
  /** The repositories the last look listed, or null before one did. */
  private served: ReadonlySet<string> | null = null;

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

  /** A look read the repository's records; the followers hear only a change. */
  read(root: string, ledger: WorkLedger): void {
    this.changing(() => this.held.set(root, heldHandedWaits(ledger)));
  }

  /** Calls `changed` whenever what holds changes, until the answer is called. */
  follow(changed: () => void): () => void {
    this.followers.add(changed);
    return () => void this.followers.delete(changed);
  }

  /** The list with each session's waits, the earliest deadline first. */
  shownIn(workspaces: readonly WorkspaceSummary[]): WorkspaceSummary[] {
    const all = this.holding();
    if (all.length === 0) return [...workspaces];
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
              const waits = byWorker.get(workerKey(workspace.workspaceId, session.agentId)) ?? [];
              if (waits.length === 0) return session;
              return { ...session, waits: waits.slice(0, MAXIMUM_SESSION_WAITS) };
            }),
          }),
    }));
  }

  private holding(): HeldHandedWait[] {
    return [...this.held]
      .filter(([root]) => this.served?.has(root) !== false)
      .flatMap(([, waits]) => waits);
  }

  private changing(change: () => void): void {
    const last = JSON.stringify(this.holding());
    change();
    if (JSON.stringify(this.holding()) !== last) for (const changed of this.followers) changed();
  }
}

const workerKey = (workspaceId: string, agentId: string): string => `${workspaceId} ${agentId}`;

const shown = ({ itemId, title, on, since, until }: HeldHandedWait): SessionWait => ({
  itemId,
  title,
  on,
  since,
  until,
});
