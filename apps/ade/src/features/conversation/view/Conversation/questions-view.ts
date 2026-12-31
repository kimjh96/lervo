import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { questionThreads } from "../../model/question-fates";
import type { RoomView } from "../../model/room";
import { useRoomStore } from "../../model/room-store";
import type { QuestionsView } from "../questions-context";

/**
 * The questions as the rows and the card share them. The card shows the question the owner chose,
 * by its line or its asker's tab, while it waits, and otherwise the first one asked.
 */
export function useQuestionsView(
  room: Pick<RoomView, "lanes" | "copies" | "speakers">,
  reachesEnd: boolean,
  /** Lets in the lines that wait, a question the reader asks to see among them. */
  letIn: (reaches: boolean) => void,
  scrollTo: (itemId: string) => void,
): QuestionsView {
  const { speakers } = room;
  // What became of each question with choices, and which still wait for the person (Lervo ADE
  // sessions, "Questions").
  const threads = useMemo(
    () => questionThreads(room.lanes, reachesEnd, room.copies),
    [room.lanes, room.copies, reachesEnd],
  );
  const leadAgentId = useRoomStore((store) => store.leadAgentId);
  const [chosen, setChosen] = useState<string | null>(null);
  const [focus, setFocus] = useState<QuestionsView["focus"]>({ seq: 0, to: "options" });
  // `reveal` stays one function while the rows it scrolls change.
  const scrolls = useRef(scrollTo);
  useLayoutEffect(() => {
    scrolls.current = scrollTo;
  });
  const reveal = useCallback(
    (itemId: string) => {
      flushSync(() => letIn(true));
      scrolls.current(itemId);
    },
    [letIn],
  );
  const show = useCallback((itemId: string, to: QuestionsView["focus"]["to"]) => {
    setChosen(itemId);
    setFocus((last) => ({ seq: last.seq + 1, to }));
  }, []);
  const { waiting } = threads;
  const shown = waiting.some((question) => question.itemId === chosen)
    ? chosen
    : (waiting[0]?.itemId ?? null);
  return useMemo(
    () => ({
      threads,
      askerOf: (itemId: string) => speakers.get(itemId) ?? leadAgentId,
      shown,
      show,
      reveal,
      focus,
    }),
    [threads, speakers, leadAgentId, shown, show, reveal, focus],
  );
}
