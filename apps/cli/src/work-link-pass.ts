// How the work link passes something on to the work room (ADR-0700): tried once more when it could
// not be saved, and then shown in its conversation with the code of why. A conversation whose repository keeps no work
// records yet is told so once.
import type { RoomContext } from "./room-delivery.js";
import type { WorkLinkPorts, WorkNotice } from "./work-link-ports.js";
import { isInactive } from "./work-messages.js";
import { failureShown } from "./work-save-failures.js";

export class WorkPassing {
  private readonly toldInactive = new Set<string>();

  constructor(
    private readonly contextOf: (sessionId: string) => Promise<RoomContext | null>,
    private readonly ports: Pick<WorkLinkPorts, "failed" | "notice" | "notRaised">,
  ) {}

  /** Answers whether `work` was passed on; false when it could not be, which is shown. */
  async pass(
    sessionId: string,
    unsaved: WorkNotice,
    work: (context: RoomContext) => Promise<void>,
  ): Promise<boolean> {
    let context: RoomContext | null = null;
    for (let tries = 1; ; tries += 1)
      try {
        context = await this.contextOf(sessionId);
        if (context !== null) await work(context);
        return true;
      } catch (error) {
        if (isInactive(error)) {
          this.tellInactive(sessionId, context);
          return false;
        }
        this.ports.failed?.(unsaved, tries, error);
        if (tries === 1) continue;
        this.ports.notice(sessionId, unsaved, failureShown(error));
        return false;
      }
  }

  /** Once in a conversation: until the next start of the core nothing changes it. */
  private tellInactive(sessionId: string, context: RoomContext | null): void {
    if (this.toldInactive.has(sessionId)) return;
    this.toldInactive.add(sessionId);
    const root = context?.repositoryRoot;
    const reason = root === undefined ? null : (this.ports.notRaised?.(root) ?? null);
    this.ports.notice(sessionId, "work_inactive", reason === null ? undefined : { reason });
  }
}
