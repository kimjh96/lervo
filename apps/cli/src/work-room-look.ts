// One look of the work room at every repository's records, in parts (ADR-0873). A look took 0.6
// seconds at the median and up to 26, and a turn's end that came meanwhile waited for all of it. Now
// each repository is two parts, its waits and then its calls, and the core link runs each in its own
// place in the order, so an end waits for one part at most.
import { nextRecordTimeOf } from "./work-room-records.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { LookContexts } from "./work-look-contexts.js";
import { LookCost } from "./work-look-cost.js";
import type { CutOffTurns } from "./work-room-cut-off.js";
import type { WorkDeliveries } from "./work-room-deliveries.js";
import { judgeHeldEndsBehindCalls, type JudgeHeldEnd } from "./work-room-held-calls.js";
import type { HeldEnds } from "./work-room-held-ends.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import type { WorkLedger } from "@lervo/repository-knowledge";

/** What one part of a look found due, and whether the look is over. */
export interface LookPart {
  readonly calls: readonly RoomDelivery[];
  /** Null while parts are left; then when records next move by themselves, or null for never. */
  readonly over: { readonly nextAt: string | null } | null;
}

/** A look that runs one part each time it is asked, on the records as they are then. */
export interface PartedLook {
  next(): Promise<LookPart>;
}

/** What a look works with: the room's own state, which every look shares. */
export interface LookRoom {
  readonly ports: WorkRoomPorts;
  readonly deliveries: WorkDeliveries;
  readonly cutOffs: CutOffTurns;
  readonly held: HeldEnds;
  readonly judge: JudgeHeldEnd;
}

type Part = () => Promise<readonly RoomDelivery[]>;

export class RoomLook implements PartedLook {
  /** The parts left; null until the repositories are listed. */
  private parts: Part[] | null = null;
  private readonly cost: LookCost;
  private readonly contexts: LookContexts;
  /** The repositories whose cut-off turns are not settled: they give out nothing at this look. */
  private readonly owed = new Set<string>();
  private repositories = 0;
  private given = 0;
  private nextAt: string | null = null;

  constructor(private readonly room: LookRoom) {
    this.cost = new LookCost(() => room.ports.now());
    this.contexts = new LookContexts((id): Promise<RoomContext | null> => room.ports.contextOf(id));
  }

  /**
   * Runs the next part. What fails is said where it fails and stops only its own part: a failure
   * that ended the whole look would leave every later call unsaid (pli_14bd4574).
   */
  async next(): Promise<LookPart> {
    // A process the app no longer asks for the turns looks at nothing: what it gave would be
    // dropped, while its lines said the calls went out (pli_3c8d04bb). The core link said so once.
    if (!this.room.ports.handsOut()) return this.over([]);
    const calls = await this.cost.part(async () => {
      try {
        this.parts ??= await this.cost.settling(() => this.listed());
        return (await this.parts.shift()?.()) ?? [];
      } catch (error) {
        this.room.ports.lookFailed?.(error);
        // Repositories that cannot be listed leave nothing to look at.
        this.parts ??= [];
        return [];
      }
    });
    this.given += calls.length;
    return this.parts!.length === 0 ? this.over(calls) : { calls, over: null };
  }

  private async over(calls: readonly RoomDelivery[]): Promise<LookPart> {
    // Each look says what it read and how long it took, a failed one too (pli_0f27aa00).
    if (this.parts !== null) {
      this.room.ports.looked?.({
        ...this.cost.read(),
        repositories: this.repositories,
        held: this.owed.size,
        given: this.given,
      });
      this.sooner(await this.room.deliveries.memory.over());
    }
    return { calls, over: { nextAt: this.nextAt } };
  }

  private async listed(): Promise<Part[]> {
    const roots = await this.room.ports.roots();
    this.room.cutOffs.among(roots);
    await this.room.deliveries.memory.begin(roots);
    return roots.flatMap((root): Part[] => {
      let read = false;
      // Both parts go by the time the first began, so a time that passes between them is not lost.
      let since = "";
      return [
        async () => {
          since = this.room.ports.now();
          read = await this.settleWaits(root);
          return [];
        },
        // Records that did not read a moment ago were reported then.
        async () => (read ? this.calls(root, since) : this.timeOfOwed(root, since)),
      ];
    });
  }

  /**
   * Whether the repository may give out calls: a held end that keeps one back is judged, and turns
   * cut off before are settled first. When they cannot be, the failure is said, and the next look
   * tries again: a call held back without a word is the miss pli_14bd4574 could not trace.
   */
  private ready(root: string): Promise<boolean> {
    const { ports, held, judge, cutOffs } = this.room;
    return this.cost.settling(async () => {
      await judgeHeldEndsBehindCalls(ports, root, held, judge);
      const settled = await cutOffs.settle(root);
      if (!settled) this.owed.add(root);
      return settled;
    });
  }

  private async read(root: string): Promise<WorkLedger | null> {
    const { ports } = this.room;
    try {
      return await this.cost.time(root, "read", () => ports.ledger(root));
    } catch (error) {
      ports.unreadable(root, error);
      return null;
    }
  }

  /** The first part of a repository: the waits that ended. Answers whether its records read. */
  private async settleWaits(root: string): Promise<boolean> {
    if (!(await this.ready(root))) return false;
    const ledger = await this.read(root);
    if (ledger === null) return false;
    this.repositories += 1;
    await this.room.deliveries
      .settleWaits(root, ledger, (step, run) => this.cost.time(root, step, run))
      .catch((error: unknown) => this.room.ports.lookFailed?.(error));
    return true;
  }

  /** The second part: its calls due now, on the records as they are after what came between. */
  private async calls(root: string, since: string): Promise<readonly RoomDelivery[]> {
    if (!(await this.ready(root))) return this.timeOfOwed(root, since);
    const ledger = await this.read(root);
    if (ledger === null) return [];
    this.timed(ledger, since);
    return this.room.deliveries.due(root, ledger, this.contexts, (step, run) =>
      this.cost.time(root, step, run),
    );
  }

  /** A repository still owed gives out nothing, but its next time may be what settles it. */
  private async timeOfOwed(root: string, since: string): Promise<readonly RoomDelivery[]> {
    const ledger = this.owed.has(root)
      ? await this.room.ports.ledger(root).catch(() => null)
      : null;
    if (ledger !== null) this.timed(ledger, since);
    return [];
  }

  private timed(ledger: WorkLedger, since: string): void {
    this.sooner(nextRecordTimeOf(ledger, since));
  }

  /** The look after this one comes at the earliest time anything waits for. */
  private sooner(at: string | null): void {
    if (at !== null && (this.nextAt === null || at < this.nextAt)) this.nextAt = at;
  }
}
