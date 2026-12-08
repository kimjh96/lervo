// ADR-0768: who the work room calls on what the owner holds. It is the owner's delegate (ADR-0765),
// in the conversation where it last started a session that was not removed since.
import { stat } from "node:fs/promises";

import { listAgents } from "@lervo/agent-workforce";
import { ownerCallKeys, type WorkAgent, type WorkLedger } from "@lervo/repository-knowledge";

import { hostedLaunchRecordsPath, readHostedLaunchRecords } from "./hosted-launch-records.js";
import { isOwnerDelegate } from "./work-owner-delegate.js";

/**
 * The owner's delegate in the repository at `root`, as the party a call reaches, or null when the
 * project has none or it has no conversation left. A registry that does not read throws, so the
 * caller says why no call went out.
 */
export async function ownerDelegateParty(
  root: string,
  launches: string = hostedLaunchRecordsPath(),
): Promise<WorkAgent | null> {
  const agents = await listAgents(root, { readOnly: true });
  const delegate = agents.find(({ agentId }) => isOwnerDelegate(agents, agentId));
  if (delegate === undefined) return null;
  const { agentId } = delegate;
  const launch = (await readHostedLaunchRecords(launches)).findLast(
    (record) => record.agentId === agentId && record.retiredAt === undefined,
  );
  return launch === undefined ? null : { kind: "agent", agentId, workspaceId: launch.workspaceId };
}

/** How the launch records stand now: a conversation that starts or is removed changes it. */
export async function launchRecordsStamp(
  launches: string = hostedLaunchRecordsPath(),
): Promise<string> {
  const stats = await stat(launches).catch(() => null);
  return stats === null ? "none" : `${stats.mtimeMs}:${stats.size}`;
}

interface Judged {
  /** The owner's records, each at the revision this read judged, as {@link ownerCallKeys} names them. */
  readonly keys: ReadonlySet<string>;
  readonly launches: string;
  readonly delegate: WorkAgent | null;
}

/**
 * The owner's delegate, read again only when what it judged may have changed: a record the owner
 * holds changed since, or a conversation started or was removed (pli_5858e4bf). The delegate's own
 * work that went up, or a project with no delegate, keeps the same keys, so it is read once and not
 * on every pass. A read that fails is not kept, so the next pass reads again.
 */
export class OwnerDelegates {
  private readonly judged = new Map<string, Judged>();

  constructor(
    private readonly read: (root: string) => Promise<WorkAgent | null> = ownerDelegateParty,
    private readonly stamp: () => Promise<string> = launchRecordsStamp,
  ) {}

  async of(root: string, ledger: WorkLedger): Promise<WorkAgent | null> {
    const keys = ownerCallKeys(ledger);
    if (keys.length === 0) return null;
    const launches = await this.stamp();
    const last = this.judged.get(root);
    if (last?.launches === launches && keys.every((key) => last.keys.has(key)))
      return last.delegate;
    const delegate = await this.read(root);
    this.judged.set(root, { keys: new Set(keys), launches, delegate });
    return delegate;
  }
}
