import { createContext, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { prefersReducedMotion } from "../../../platform/environment";
import { type Arrival, type Paces, nextShown, paceDeadline, recordArrival } from "../model/pacing";
import { ReaderHolds } from "./held-window";

/**
 * The paces of the list a reply's row shows in, which a row mounted again continues instead of
 * starting over. Outside a list, a reply's pace lasts as long as its row.
 */
export const ListPaces = createContext<Paces | null>(null);

/**
 * The part of item `id`'s streaming `text` to show now (ADE motion, "A reply streams"). Text
 * present when the item first mounts shows at once, so history and a reopened conversation never
 * animate; text that arrives later flows in over a few frames. Each growth's arrival is kept, so
 * text shows within `PACE_MS` of its own arrival even while more keeps coming. Nothing runs once
 * the text is caught up, and reduced motion shows everything at once. `arrivedAt` is when the
 * text's latest growth reached the page, when the conversation knows it; the pace then counts from
 * that moment rather than from the frame that rendered it. While the reader's scroll holds the list
 * (`ReaderHolds`), the pace waits, so the reply grows under no scroll; at rest, the text whose time
 * passed shows at once. A row the list mounts again continues the pace its item had (`ListPaces`).
 */
export function usePacedText(id: string, text: string, arrivedAt?: number): string {
  const paces = useContext(ListPaces);
  const [shown, setShown] = useState(() =>
    Math.min(paces?.at(id)?.shown ?? text.length, text.length),
  );
  const arrivals = useRef<readonly Arrival[]>(paces?.at(id)?.arrivals ?? []);
  const holds = useContext(ReaderHolds);
  const behind = shown < text.length && !prefersReducedMotion();
  const paced = behind && !holds;
  const showing = behind ? shown : text.length;
  // What the row showed as the reader's scroll took hold, which it keeps until the list rests.
  // The hold commits within the reader's input, alone in its render, so the row shows there what it
  // already showed. A frame's update asked before that input still renders after it, computed when
  // it was asked, and grew the reply 14 px under the reader's scroll, which the list then wrote
  // over (pli_293eb314); so the length is kept where the row renders, not where a frame asks.
  const [heldAt, setHeldAt] = useState<number | null>(null);
  if (holds !== (heldAt !== null)) setHeldAt(holds ? showing : null);
  const visible = heldAt ?? showing;

  useEffect(() => {
    const at = arrivedAt ?? performance.now();
    arrivals.current = recordArrival(arrivals.current, shown, text.length, at);
    // `shown` only prunes the arrivals here; a frame's own update must not record one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  // A row mounted again while the list is held starts from what this one showed, not further.
  useEffect(() => {
    paces?.keep(id, { shown: visible, arrivals: arrivals.current }, text.length);
  }, [paces, id, visible, text]);

  useEffect(() => {
    if (!paced) return;
    let frame = 0;
    // Set when these frames end. The step's own render can end them: it commits within the step,
    // and the effects it changes are cleaned up there, before the step asks for its next frame.
    let ended = false;
    let previous = performance.now();
    const step = (now: number) => {
      const elapsed = now - previous;
      previous = now;
      // The step renders in the frame that paces it, before that frame's layout, where the list's
      // resize observer measures it. Left as an ordinary update, it rendered in a later task, or
      // inside the next synchronous render: when rows mounted above the reader, the virtualizer
      // rendered within its resize observer, and React 19 takes every pending default update into
      // such a render, so the reply grew during the observer's delivery and its new height went
      // undelivered for a frame (pli_c053a5bb).
      flushSync(() =>
        setShown((value) => {
          const deadline = paceDeadline(arrivals.current, value) ?? now;
          return nextShown(text, value, elapsed, deadline - now + elapsed);
        }),
      );
      // Catching up ends `behind`, and with it these frames. So does new text, whose frames pace it
      // instead: a step that went on after its render ended it kept pacing the text it started
      // with, set the reply back to that text's end each frame, and the reply shrank by up to 300
      // characters at the live end (pli_c71799a3).
      if (!ended) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      ended = true;
      cancelAnimationFrame(frame);
    };
  }, [paced, text]);

  return visible < text.length ? text.slice(0, visible) : text;
}
