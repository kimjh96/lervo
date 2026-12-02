// The turns a conversation's delivered messages recall (Lervo ADE rooms, "Routing"), as this
// process remembers them.
import type { RoomTurn } from "./room-envelope.js";

const RECENT_KEPT = 16;

export class RecentTurns {
  private readonly rooms = new Map<string, RoomTurn[]>();

  remember(workspaceId: string, turn: RoomTurn): void {
    const recent = this.rooms.get(workspaceId) ?? [];
    const last = recent.at(-1);
    // The owner's turn sent to several agents is one turn.
    if (last?.speaker === turn.speaker && last.text === turn.text) return;
    this.rooms.set(workspaceId, [...recent, turn].slice(-RECENT_KEPT));
  }

  /** The conversation's recent turns, oldest first. */
  of(workspaceId: string): readonly RoomTurn[] {
    return [...(this.rooms.get(workspaceId) ?? [])];
  }
}
