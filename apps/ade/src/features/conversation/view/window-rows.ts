// What the view reads of the windows: their rows, which stay the same while an agent writes, and
// apart from them the text a reply has grown to. A view that read a whole window would work
// through every row it holds for each frame of streamed text (pli_06976a54).
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { laneOf } from "../model/questions";
import type { MemberLane, MemberRows } from "../model/room";
import { useRoomStore } from "../model/room-store";
import { useConversationStore } from "../model/store";
import type { ConversationWindow } from "../model/window";

const rowsOf = ({ grown: _grown, ...rows }: ConversationWindow) => rows;

/** The lead's window without its growing text. */
export function useLeadRows(): Omit<ConversationWindow, "grown"> {
  return useConversationStore(useShallow((store) => rowsOf(store.window)));
}

/** One value of each joined agent's lane, by session. */
function eachLane<Value>(
  members: Readonly<Record<string, MemberLane>>,
  value: (lane: MemberLane) => Value,
): Record<string, Value> {
  return Object.fromEntries(
    Object.entries(members).map(([sessionId, lane]) => [sessionId, value(lane)]),
  );
}

/** The joined agents' lanes without their growing text, in the order they joined. */
export function useMemberRows(): readonly MemberRows[] {
  const items = useRoomStore(
    useShallow((store) => eachLane(store.members, (lane) => lane.window.items)),
  );
  const earlier = useRoomStore(
    useShallow((store) => eachLane(store.members, (lane) => lane.window.hasEarlier)),
  );
  const later = useRoomStore(
    useShallow((store) => eachLane(store.members, (lane) => lane.window.hasLater)),
  );
  const heldUntil = useRoomStore(
    useShallow((store) => eachLane(store.members, (lane) => lane.window.heldUntil)),
  );
  const agents = useRoomStore(
    useShallow((store) => eachLane(store.members, (lane) => lane.agentId)),
  );
  return useMemo(
    () =>
      Object.entries(items).map(([sessionId, held]) => {
        const until = heldUntil[sessionId];
        return {
          agentId: agents[sessionId] ?? "",
          sessionId,
          window: {
            items: held,
            hasEarlier: earlier[sessionId] ?? false,
            hasLater: later[sessionId] ?? false,
            ...(until === undefined ? {} : { heldUntil: until }),
          },
        };
      }),
    [items, earlier, later, heldUntil, agents],
  );
}

/** The text a timeline's item has grown to, or undefined while its own text is whole. */
export function useGrownText(itemId: string): string | undefined {
  const lead = useConversationStore((store) => store.window.grown?.[itemId]);
  const member = useRoomStore((store) => {
    const sessionId = laneOf(itemId);
    return store.members[sessionId]?.window.grown?.[itemId.slice(sessionId.length + 1)];
  });
  return lead ?? member;
}
