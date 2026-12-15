const PAST_END = "data-past-end";
/** The room at zero or more, which the list's stylesheet adds to its end padding. */
const ROOM_END = "--room-end";

/** A mounted row's place in the virtualizer: its start and end, counted from the list's end. */
interface Placed {
  readonly start: number;
  readonly end: number;
}

/** Where the list shows the room under its rows. */
interface RoomLayout<Row> {
  /**
   * The list's props: the room in its end padding, and how far it draws its rows past its end, down, as its
   * `translate` and as its mark, read back with `pastEndOf`.
   */
  readonly list: {
    readonly [PAST_END]: number;
    readonly style: { readonly [ROOM_END]: string; readonly translate?: string };
  };
  /**
   * Each row the list renders, counted from the list's end, with the gap drawn above it, which
   * stands for the rows not mounted between it and the row above.
   */
  readonly rows: readonly { readonly row: Row; readonly gap: number }[];
}

/**
 * Lays out the room under the rows (`keptPlace`) in the list: the end padding, the gaps that stand
 * for the rows not mounted between the rows it renders, and how far it draws them past its end.
 *
 * The room is the virtualizer's start padding, so the first row's start counts it. A room at zero
 * or more is the end padding, outside the box the view watches for rows that change on their own:
 * the view sets the room as it hears them, and a room inside that box changed it again in the same
 * delivery (`useKeptPlace`). A room below zero is growth below a scrolling reader that the view
 * took instead of writing their scroll. Padding cannot go below zero, and in the column-reverse
 * scroller a negative end margin pushed rows into overflow the reader could not reach (CSS
 * Overflow 3; Bora on #1687). So the list draws every row past its end by that part of the room,
 * with a `translate`, which leaves the arrival's transform to its motion, and each row stands
 * where the virtualizer places it. A transform's overflow past the scroll's origin stays in reach
 * only as far as it passes the scroller's own end padding: WebKit extends the scroll's range past
 * zero by the transform less that padding (headless WebKit 27.2 probe, 2026-12-16: a 300 px
 * transform under 119 px of scroller padding reached 181 px; with the padding inside the list,
 * 300 px). So the dock's room lies in the list's end padding with this room, and the scroller keeps
 * none at its end (Conversation.module.css); a read down stopped 119 px short of the end with it
 * there (pli_570049f8). The view counts the list's end from the rows drawn there (`fromEnd`).
 *
 * The room below zero once came out of the unmounted rows below the reader, so a row that grew past
 * them had its growth written over the reader's moving scroll, and the rows under a shortened gap
 * stood higher than the virtualizer placed them (pli_bd3de1ae).
 */
export function roomLayout<Row extends Placed>(rows: readonly Row[]): RoomLayout<Row> {
  const start = rows[0]?.start ?? 0;
  const pastEnd = Math.max(0, -start);
  return {
    list: {
      [PAST_END]: pastEnd,
      style: {
        [ROOM_END]: `${String(Math.max(0, start))}px`,
        ...(pastEnd === 0 ? {} : { translate: `0 ${String(pastEnd)}px` }),
      },
    },
    rows: rows.map((row, at) => {
      const above = rows[at + 1];
      return { row, gap: above === undefined ? 0 : above.start - row.end };
    }),
  };
}

/** How far `list` draws its rows past its end, as the list marked it (`roomLayout`). */
export const pastEndOf = (list: Element | null) => Number(list?.getAttribute(PAST_END) ?? 0);
