import type { ProjectStorage } from "@lervo/project-storage";
import { calculateProjectIdentityHash } from "@lervo/sync-contract";

import {
  recordConvergenceOwnerChange,
  type ConvergenceOwnerChangeReason,
} from "./convergence-owner-event.js";
import {
  readConvergenceOwnerFence,
  writeConvergenceOwnerFence,
  type ConvergenceOwnerFence,
} from "./convergence-owner-fence.js";
import { foreignKnowledgeCommits } from "./convergence-owner-history.js";
import {
  loadOrCreateConvergenceOwnerHost,
  type ConvergenceOwnerHost,
} from "./convergence-owner-host.js";
import {
  CONVERGENCE_OWNER_LEASE_TTL_MS,
  CONVERGENCE_OWNER_YIELD_MS,
  hubRetiredVerdict,
  ownerHolderKey,
  standaloneVerdict,
  type ConvergenceOwnerVerdict,
} from "./convergence-owner-verdict.js";

type OwnerStorage = Pick<
  ProjectStorage,
  "events" | "manifest" | "paths" | "writableEventSchemaVersion"
>;

const iso = (milliseconds: number) => new Date(milliseconds).toISOString();

/**
 * ADR-0466 convergence ownership for one checkout, `standalone` since ADR-0694 retired the Hub.
 * Every observation persists the verdict as the commit fence before returning, so a process that
 * loses ownership stops committing even while an earlier cycle is still running. Calls are
 * serialized.
 */
export class ConvergenceOwnership {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  constructor(
    private readonly input: {
      storage: OwnerStorage;
      /** Absent only for release, which never contends for ownership. */
      provider?: "codex" | "claude";
      now?: () => number;
    },
  ) {
    this.now = input.now ?? Date.now;
  }

  observe(): Promise<ConvergenceOwnerVerdict> {
    return this.serialized(() => this.observeNow());
  }

  /** Yields for one lifetime, so a host whose knowledge commits it saw can take over. */
  release(): Promise<{ verdict: ConvergenceOwnerVerdict }> {
    return this.serialized(async () => {
      const host = await loadOrCreateConvergenceOwnerHost(this.root);
      const now = this.now();
      const verdict = await this.settle(
        host,
        {
          role: "yielding",
          reason: "convergence_owner_released",
          mode: host.config.coordination.mode,
          hostHash: host.hostHash,
          hostLabel: host.config.hostLabel,
          holder: null,
          validUntil: null,
          wakeAt: iso(now + CONVERGENCE_OWNER_YIELD_MS),
          grantedAt: null,
          yieldUntil: iso(now + CONVERGENCE_OWNER_YIELD_MS),
          observedAt: iso(now),
        },
        "release",
      );
      return { verdict };
    });
  }

  private get root(): string {
    return this.input.storage.paths.repositoryRoot;
  }

  private serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async observeNow(): Promise<ConvergenceOwnerVerdict> {
    const now = this.now();
    let host: ConvergenceOwnerHost;
    try {
      host = await loadOrCreateConvergenceOwnerHost(this.root);
    } catch {
      const verdict: ConvergenceOwnerVerdict = {
        role: "unverifiable",
        reason: "convergence_owner_host_invalid",
        mode: "standalone",
        hostHash: null,
        hostLabel: null,
        holder: null,
        validUntil: null,
        wakeAt: null,
        grantedAt: null,
        yieldUntil: null,
        observedAt: iso(now),
      };
      const fence = await readConvergenceOwnerFence(this.root);
      await writeConvergenceOwnerFence(this.root, {
        schemaVersion: 1,
        verdict,
        recordedHolderKey: fence?.recordedHolderKey ?? null,
      });
      return verdict;
    }
    const previous = (await readConvergenceOwnerFence(this.root))?.verdict ?? null;
    const identity = { hostHash: host.hostHash, hostLabel: host.config.hostLabel };
    if (
      previous?.role === "yielding" &&
      previous.hostHash === host.hostHash &&
      previous.yieldUntil !== null &&
      Date.parse(previous.yieldUntil) > now
    )
      return previous;
    // ADR-0694: Lervo turns a Hub configuration it wrote `standalone`; only an operator-written
    // one can still name the retired Hub, and Lervo never rewrites it.
    if (host.config.coordination.mode === "hub")
      return this.settle(host, hubRetiredVerdict({ now, host: identity }), null);
    return this.settle(
      host,
      standaloneVerdict({
        foreignCommits: await foreignKnowledgeCommits({
          repositoryRoot: this.root,
          hostHash: host.hostHash,
          since: now - CONVERGENCE_OWNER_LEASE_TTL_MS,
        }),
        now,
        host: identity,
      }),
      "standalone",
    );
  }

  private get repositoryIdentityHash(): string {
    return calculateProjectIdentityHash(this.input.storage.manifest);
  }

  /**
   * Persists the verdict as the commit fence, then records a holder change once. A release or a
   * delegation loss records the end of this host's holding even though no new holder is known.
   */
  private async settle(
    host: ConvergenceOwnerHost,
    verdict: ConvergenceOwnerVerdict,
    reason: ConvergenceOwnerChangeReason | null,
  ): Promise<ConvergenceOwnerVerdict> {
    const fence = await readConvergenceOwnerFence(this.root);
    const recorded = fence?.recordedHolderKey ?? null;
    const key = ownerHolderKey(verdict);
    const ended =
      (reason === "release" || reason === "delegation") &&
      recorded !== null &&
      recorded.startsWith(`${host.hostHash}#`);
    const changed = (key !== null && key !== recorded) || ended;
    const next: ConvergenceOwnerFence = {
      schemaVersion: 1,
      verdict,
      recordedHolderKey: changed ? (ended ? null : key) : recorded,
    };
    await writeConvergenceOwnerFence(this.root, next);
    if (changed && reason !== null) {
      try {
        recordConvergenceOwnerChange(this.input.storage, {
          repositoryIdentityHash: this.repositoryIdentityHash,
          holderHostHash: ended ? null : (verdict.holder?.hostHash ?? null),
          previousHolderHostHash: recorded === null ? null : recorded.split("#")[0]!,
          observerHostHash: host.hostHash,
          generation: ended ? null : (verdict.holder?.generation ?? null),
          mode: verdict.mode,
          reason,
          occurredAt: verdict.observedAt,
        });
      } catch {
        // The fence already carries ownership; the canonical record is retried on the next change.
        await writeConvergenceOwnerFence(this.root, { ...next, recordedHolderKey: recorded });
      }
    }
    return verdict;
  }
}
