// One look of the work room at every repository's records, in parts (ADR-0873). A look took 0.6
// seconds at the median and up to 26, and a turn's end that came meanwhile waited for all of it. Now
// each repository is two parts, its waits and then its calls, and the core link runs each in its own
// place in the order, so an end waits for one part at most. A repository that rests has no part
// (ADR-0980).
import { nextRecordTimeOf } from "./work-room-records.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { LookContexts } from "./work-look-contexts.js";
import { LookCost } from "./work-look-cost.js";
import type { CutOffTurns } from "./work-room-cut-off.js";
import type { WorkDeliveries } from "./work-room-deliveries.js";
import { judgeHeldEndsBehindCalls, type JudgeHeldEnd } from "./work-room-held-calls.js";
import type { HeldEnds } from "./work-room-held-ends.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import { type LookCause, RestingRepositories } from "./work-room-resting.js";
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

/** How a repository's first part went: its records did not read, or its waits left more to ask. */
type Settled = "unread" | "asks_again" | "settled";

/** The looks of one work room, which share what each repository was left with. */
export class RoomLooks {
  private readonly resting: RestingRepositories;

  constructor(private readonly room: LookRoom) {
    this.resting = new RestingRepositories(room.ports);
  }

  begin(cause: LookCause): PartedLook {
    return new RoomLook(this.room, this.resting, cause);
  }

  /** A whole look at once: every call that may go out now. */
  async whole(): Promise<RoomDelivery[]> {
    const look = this.begin("sessions");
    const due: RoomDelivery[] = [];
    for (;;) {
      const { calls, over } = await look.next();
      due.push(...calls);
      if (over !== null) return due;
    }
  }
}

class RoomLook implements PartedLook {
  /** The parts left; null until the repositories are listed. */
  private parts: Part[] | null = null;
  private readonly cost: LookCost;
  private readonly contexts: LookContexts;
  /** The repositories whose cut-off turns are not settled: they give out nothing at this look. */
  private readonly owed = new Set<string>();
  private repositories = 0;
  private unread = 0;
  private given = 0;
  private nextAt: string | null = null;

  constructor(
    private readonly room: LookRoom,
    private readonly resting: RestingRepositories,
    private readonly cause: LookCause,
  ) {
    this.cost = new LookCost(() => room.ports.now());
    this.contexts = new LookContexts((id): Promise<RoomContext | null> => room.ports.contextOf(id));
  }

  /**
   * Runs the next part. What fails is said where it fails and stops only its own part: a failure
   * that ended the whole look would leave every later call unsaid (pli_14bd4574). Nothing else
   * may ask for a look after it, so it leaves a time to try again (pli_4026ac78).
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
        this.failed(error);
        if (this.parts === null) {
          // Repositories that cannot be listed leave nothing to look at.
          this.resting.unlisted();
          this.parts = [];
        }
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
        resting: this.unread,
        held: this.owed.size,
        given: this.given,
      });
      this.sooner(await this.room.deliveries.memory.over());
    }
    return { calls, over: { nextAt: this.nextAt } };
  }

  /**
   * Whether a repository may go unread. One owed a settlement may not, nor one whose turn waits for
   * memory: a look that skips it would say that nothing waits, and lose who waits longest (ADR-0984).
   */
  private mayRest(root: string): boolean {
    return !this.room.cutOffs.owes(root) && !this.room.deliveries.memory.holdsIn(root);
  }

  private async listed(): Promise<Part[]> {
    const roots = await this.room.ports.roots();
    this.room.cutOffs.among(roots);
    this.room.ports.rootsListed?.(roots);
    this.resting.look(this.cause);
    await this.room.deliveries.memory.begin(roots);
    return roots.flatMap((root): Part[] => {
      const rest = this.mayRest(root) ? this.resting.of(root) : null;
      if (rest !== null) {
        this.unread += 1;
        this.sooner(rest.until);
        return [];
      }
      let settled: Settled = "unread";
      // Both parts go by the time the first began, so a time that passes between them is not lost.
      let since = "";
      return [
        async () => {
          since = this.room.ports.now();
          settled = await this.settleWaits(root);
          return [];
        },
        // Records that did not read a moment ago were reported then.
        async () =>
          settled === "unread" ? this.timeOfOwed(root, since) : this.calls(root, since, settled),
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
      if (!settled) {
        this.owed.add(root);
        this.sooner(this.resting.retryAt());
      }
      return settled;
    });
  }

  private async read(root: string): Promise<WorkLedger | null> {
    const { ports } = this.room;
    try {
      return await this.cost.time(root, "read", () => ports.ledger(root));
    } catch (error) {
      ports.unreadable(root, error);
      this.sooner(this.resting.retryAt());
      return null;
    }
  }

  /** The first part of a repository: the waits that ended. */
  private async settleWaits(root: string): Promise<Settled> {
    if (!(await this.ready(root))) return "unread";
    const ledger = await this.read(root);
    if (ledger === null) return "unread";
    this.repositories += 1;
    try {
      const runnersLeft = await this.room.deliveries.settleWaits(root, ledger, (step, run) =>
        this.cost.time(root, step, run),
      );
      return runnersLeft ? "asks_again" : "settled";
    } catch (error) {
      this.failed(error);
      return "asks_again";
    }
  }

  /** The second part: its calls due now, on the records as they are after what came between. */
  private async calls(
    root: string,
    since: string,
    settled: Exclude<Settled, "unread">,
  ): Promise<readonly RoomDelivery[]> {
    if (!(await this.ready(root))) return this.timeOfOwed(root, since);
    // Taken before the read, so a change that comes with it is read again and never missed.
    const head = this.resting.headOf(root);
    const ledger = await this.read(root);
    if (ledger === null) return [];
    this.room.ports.recordsRead?.(root, ledger);
    const nextAt = nextRecordTimeOf(ledger, since);
    this.sooner(nextAt);
    const due = await this.room.deliveries.due(
      root,
      ledger,
      this.contexts,
      this.cost.callsOf(root),
    );
    this.resting.read(root, head, ledger, { nextAt, asksAgain: settled === "asks_again" });
    return due;
  }

  /** A repository still owed gives out nothing, but its next time may be what settles it. */
  private async timeOfOwed(root: string, since: string): Promise<readonly RoomDelivery[]> {
    const ledger = this.owed.has(root)
      ? await this.room.ports.ledger(root).catch(() => null)
      : null;
    if (ledger !== null) this.sooner(nextRecordTimeOf(ledger, since));
    return [];
  }

  private failed(error: unknown): void {
    this.room.ports.lookFailed?.(error);
    this.sooner(this.resting.retryAt());
  }

  /** The look after this one comes at the earliest time anything waits for. */
  private sooner(at: string | null): void {
    if (at !== null && (this.nextAt === null || at < this.nextAt)) this.nextAt = at;
  }
}
