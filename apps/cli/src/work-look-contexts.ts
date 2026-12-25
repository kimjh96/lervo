// The conversations one look of the work room reads (pli_d9f2fa68). A look asked for the conversation
// of each call it looked at, once or more for each call, and loading one reads the project's team.
// Calls held back stay due, so the look's cost grew with the calls waiting, not with what changed: on
// 12-19, 124 calls in 5 conversations took 6.4 to 10.5 s to load, and the 5 conversations once took
// 0.3 to 1.2 s. A look now loads each conversation once, and the next look loads it again.
import type { RoomContext } from "./room-delivery.js";

/** The conversations one look loaded, by workspace. */
export class LookContexts {
  private readonly loaded = new Map<string, Promise<RoomContext | null>>();

  constructor(private readonly load: (workspaceId: string) => Promise<RoomContext | null>) {}

  /**
   * The conversation as this look first loaded it. A load that failed is not kept: the call that
   * asked fails, and the next call of the look loads it again, as each call did before.
   */
  of(workspaceId: string): Promise<RoomContext | null> {
    const known = this.loaded.get(workspaceId);
    if (known !== undefined) return known;
    const loading = this.load(workspaceId);
    this.loaded.set(workspaceId, loading);
    loading.catch(() => {
      if (this.loaded.get(workspaceId) === loading) this.loaded.delete(workspaceId);
    });
    return loading;
  }
}
