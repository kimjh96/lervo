// ADR-0768: who the work room calls on what the owner holds. It is the owner's delegate (ADR-0765),
// in the conversation where it last started a session that was not removed since.
import { stat } from "node:fs/promises";

import { agentListingSourcePaths, listAgents } from "@lervo/agent-workforce";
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

async function fileStamp(path: string): Promise<string> {
  const stats = await stat(path).catch(() => null);
  return stats === null ? "none" : `${stats.ino}:${stats.mtimeMs}:${stats.size}`;
}

/**
 * How what {@link ownerDelegateParty} reads stands now: the project's agent registry, which a hire,
 * a suspension, a retirement, or a change of role changes (pli_5858e4bf), and the launch records,
 * which a conversation that starts or is removed changes. A registry whose path does not resolve
 * stamps as missing, as the read finds no agents there or fails on its own.
 */
export async function ownerDelegateStamp(
  root: string,
  launches: string = hostedLaunchRecordsPath(),
): Promise<string> {
  const registry = await agentListingSourcePaths(root).then(
    ({ files }) => files,
    () => [],
  );
  const stamps = await Promise.all([launches, ...registry].map(fileStamp));
  return stamps.join("|");
}

interface Judged {
  /** The owner's records, each at the revision this read judged, as {@link ownerCallKeys} names them. */
  readonly keys: ReadonlySet<string>;
  /** {@link ownerDelegateStamp} as it stood before that read. */
  readonly stamp: string;
  readonly delegate: WorkAgent | null;
}

/**
 * The owner's delegate, read again only when what it judged may have changed: a record the owner
 * holds changed since, an agent was hired, suspended, retired, or given another role, or a
 * conversation started or was removed (pli_5858e4bf). The delegate's own
 * work that went up, or a project with no delegate, keeps the same keys, so it is read once and not
 * on every pass. A read that fails is not kept, so the next pass reads again.
 */
export class OwnerDelegates {
  private readonly judged = new Map<string, Judged>();

  constructor(
    private readonly read: (root: string) => Promise<WorkAgent | null> = ownerDelegateParty,
    private readonly stamp: (root: string) => Promise<string> = ownerDelegateStamp,
  ) {}

  async of(root: string, ledger: WorkLedger): Promise<WorkAgent | null> {
    const keys = ownerCallKeys(ledger);
    if (keys.length === 0) return null;
    const stamp = await this.stamp(root);
    const last = this.judged.get(root);
    if (last?.stamp === stamp && keys.every((key) => last.keys.has(key))) return last.delegate;
    const delegate = await this.read(root);
    this.judged.set(root, { keys: new Set(keys), stamp, delegate });
    return delegate;
  }
}
