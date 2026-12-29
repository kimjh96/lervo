// What agents handed Lervo to wait for (ADR-0730), as the conversation list shows it: a command Lervo
// runs for an agent is the agent's work, which runs though its session rests (pli_c11f48b5). The
// looks at the work records say what holds, so a list reads no records of its own.
import { heldHandedWaits, type HeldHandedWait, type WorkLedger } from "@lervo/repository-knowledge";
import { MAXIMUM_SESSION_WAITS, type SessionWait } from "@lervo/session-host-contract";

import type { WorkspaceSummary } from "./workspace-list-service.js";

/** The waits that hold in every repository, as the last look at each read them. */
export class HandedWaits {
  private readonly held = new Map<string, readonly HeldHandedWait[]>();
  private readonly followers = new Set<() => void>();

  /** A look read the repository's records; the followers hear only a change. */
  read(root: string, ledger: WorkLedger): void {
    const next = heldHandedWaits(ledger);
    const last = this.held.get(root) ?? [];
    this.held.set(root, next);
    if (JSON.stringify(last) !== JSON.stringify(next))
      for (const changed of this.followers) changed();
  }

  /** Calls `changed` whenever what holds changes, until the answer is called. */
  follow(changed: () => void): () => void {
    this.followers.add(changed);
    return () => void this.followers.delete(changed);
  }

  /** The list with each session's waits, the earliest deadline first. */
  shownIn(workspaces: readonly WorkspaceSummary[]): WorkspaceSummary[] {
    const all = [...this.held.values()].flat();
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
}

const workerKey = (workspaceId: string, agentId: string): string => `${workspaceId} ${agentId}`;

const shown = ({ itemId, title, on, since, until }: HeldHandedWait): SessionWait => ({
  itemId,
  title,
  on,
  since,
  until,
});
