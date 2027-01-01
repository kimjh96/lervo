import type { ConversationItem } from "@lervo/session-host-contract";
import type { Virtualizer } from "@tanstack/react-virtual";
import { type RefObject, useLayoutEffect, useState } from "react";

import {
  type JumpShown,
  type LastInput,
  type PageScroll,
  type PageScrollLog,
  usePageScrollLog,
  useViewMoveLog,
  type ViewMove,
  type ViewMoveLog,
} from "../../../../ports";
import { BEFORE_MS, type EndLeft, JumpShowings } from "../../model/jump-shown";
import { PageScrollRun } from "../../model/page-scroll";
import { type ViewFrame, ViewMoves } from "../../model/view-moves";
import { END_PX } from "./live-end";
import { turnOfKey } from "./turn-of-key";
import { rowOf } from "../../model/row-names";

type ScrollWrite = Virtualizer<HTMLDivElement, Element>["options"]["scrollToFn"];

/** How long the view stays still before its frames are no longer read. */
const STILL_MS = 200;

/**
 * Where the view and its mounted rows stood in one painted frame. Two of them are filled in turn, so
 * a frame leaves nothing behind for the page's memory to grow by.
 */
class Place {
  readonly rows: Element[] = [];
  readonly tops: number[] = [];
  top = 0;
  end = 0;
  list = 0;
  view = 0;

  /**
   * Reads where the view stands. It writes nothing, and runs after the frame's own layout. A row's
   * place in the flow is a whole pixel, which the judgment's tolerance covers; a box of its own for
   * every row and frame cost the page memory. A row laid aside to be measured is on no screen and
   * has no place.
   */
  fill(scroller: HTMLElement, flow: HTMLElement): void {
    const from = flow.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    this.clear();
    for (let row = flow.firstElementChild; row !== null; row = row.nextElementSibling) {
      const { dataset, offsetTop } = row as HTMLElement;
      if (dataset["aside"] !== undefined) continue;
      this.rows.push(row);
      this.tops.push(from + offsetTop);
    }
    this.top = scroller.scrollTop;
    this.list = scroller.scrollHeight;
    this.view = scroller.clientHeight;
    this.end = this.list - this.view;
  }

  /** Lets the rows go, so none outlives its time in the list. */
  clear(): void {
    this.rows.length = this.tops.length = 0;
  }
}

/** How far the first row on screen that both places hold moved between them, if they share one. */
function shiftBetween(before: Place, now: Place): number | null {
  let shift: number | null = null;
  // The first row on screen is the last one that starts at or above the view's top; the rows below
  // it stand in for it when it was not mounted before.
  for (let index = 0; index < now.rows.length; index += 1) {
    const row = now.rows[index];
    const top = now.tops[index] ?? 0;
    if (row === undefined || top >= now.view || (shift !== null && top > 0)) break;
    const was = before.tops[before.rows.indexOf(row)];
    if (was !== undefined) shift = top - was;
  }
  return shift;
}

/**
 * Watches one conversation's view and records the moves no reader made, each time "Jump to latest"
 * showed, and what the page did while a reader scrolled (ADE conversation scroll, "The record of a
 * move" and "The record of a scroll").
 * It reads a frame only while something moves or arrives, after that frame painted, and changes
 * nothing in the page.
 */
class ViewWatch {
  private readonly log: ViewMoveLog;
  private readonly scrolls: PageScrollLog;
  /** The scroll's record, once the shell has said when one is over; none is kept before. */
  private scroll: PageScrollRun | null = null;
  /** When the first script of the frame to be read ran. */
  private frameAt = 0;
  private moves = new ViewMoves();
  private jumps = new JumpShowings();
  /** Whether "Jump to latest" is in the page. */
  private jumpDrawn = false;
  /** Whether the list holds the view at its end, and how it last let it go. */
  private held = true;
  private left: EndLeft | null = null;
  /** When a wheel or a key last turned up, and when one last turned down. */
  private turnedUpAt = -Infinity;
  private turnedDownAt = -Infinity;
  private place = new Place();
  private spare = new Place();
  /**
   * When the frame to be read and the one last read began, and when that one was read. Scripts that
   * hold a frame make it paint late, and the next one begin late: the wait before a frame is the
   * longer of the two, from one beginning to the next or from one reading to the next.
   */
  private beganAt = 0;
  private readBeganAt = 0;
  private readAt = 0;
  private movedAt = 0;
  private openedAt = 0;
  private reading = false;
  private written = 0;
  private rowsBefore = 0;
  private rowsAfter = 0;
  /** When the draw under way began, and what the draws took since the last read. */
  private drawBeganAt: number | null = null;
  private drawMs = 0;
  private items: readonly ConversationItem[] = [];
  /** Whether the list's first rows came and no frame since has laid them out. */
  private landing = false;
  private input: { readonly kind: LastInput; readonly at: number } = { kind: "none", at: 0 };

  constructor(log: ViewMoveLog, scrolls: PageScrollLog) {
    this.log = log;
    this.scrolls = scrolls;
  }

  /** The virtualizer's scroll write, noting its distance: the list's move and not the reader's. */
  readonly writes =
    (write: ScrollWrite): ScrollWrite =>
    (offset, options, instance) => {
      const element = instance.scrollElement;
      const before = element instanceof Element ? element.scrollTop : 0;
      write(offset, options, instance);
      if (element instanceof Element) this.written += element.scrollTop - before;
    };

  /**
   * Notes that React renders the conversation. A render that sets its own state is called again in
   * the same draw, which began with the first. React draws the conversation from its render to its
   * commit without a pause, so a draw it dropped is over before the next microtask.
   */
  begins(): void {
    if (this.drawBeganAt !== null) return;
    this.drawBeganAt = performance.now();
    queueMicrotask(() => (this.drawBeganAt = null));
  }

  /** Notes, as the last of a commit's layout effects, that the draw is in the page. */
  readonly drawn = (): void => {
    if (this.drawBeganAt !== null) this.drawMs += performance.now() - this.drawBeganAt;
    this.drawBeganAt = null;
  };

  /** Notes which rows came with a commit, before the first row it had and after the last. */
  readonly rowsShown = (items: readonly ConversationItem[]): void => {
    const first = this.items[0] && rowOf(this.items[0]);
    const newFirst = items[0] && rowOf(items[0]);
    let before = 0;
    if (first !== undefined && first !== newFirst) {
      const at = items.findIndex((item) => rowOf(item) === first);
      before = at >= 0 ? at : -this.items.findIndex((item) => rowOf(item) === newFirst);
    }
    this.rowsBefore += before;
    this.rowsAfter += items.length - this.items.length - before;
    if (this.items.length === 0 && items.length > 0) this.landing = true;
    this.items = items;
    this.wake();
  };

  /**
   * Takes each judgment of whether the view stands at the end, and whether the reader had scrolled
   * up then. What let the view go is known only at that moment: by the frame that shows the button,
   * the list may have followed again.
   */
  readonly judged = (atEnd: boolean, up: boolean): void => {
    if (this.held && !atEnd) {
      const since = performance.now() - BEFORE_MS;
      const turnedUp = this.turnedUpAt >= since;
      this.left = { up, turnedUp, turnedDown: this.turnedDownAt >= since };
    }
    this.held = atEnd;
  };

  /** Notes a wheel or a key heard at `at` that turns the list by `deltaY`, down when positive. */
  private turns(deltaY: number, at: number): void {
    if (deltaY < 0) this.turnedUpAt = at;
    if (deltaY > 0) this.turnedDownAt = at;
  }

  /** Takes "Jump to latest" as the page draws it, and null once it is gone. */
  readonly jump = (button: Element | null): void => {
    this.jumpDrawn = button !== null;
    this.wake();
  };

  /** Starts watching; the returned function records what was under way and stops. */
  start(scroller: HTMLElement, flow: HTMLElement): () => void {
    let stopped = false;
    this.moves = new ViewMoves();
    this.jumps = new JumpShowings();
    this.openedAt = performance.now();
    void this.scrolls.limits().then((limits) => {
      if (!stopped && limits !== null) this.scroll = new PageScrollRun(limits);
    });
    // Asked from inside a frame, reads that frame: its layout is done once it painted, which the
    // task after it finds. A timer brings that task, because a message for every frame raised the
    // page's peak memory by about 35 MB in WebKit.
    let asked: ReturnType<typeof setTimeout> | undefined;
    const readPainted = () => {
      asked = undefined;
      if (!stopped && this.read(scroller, flow)) requestAnimationFrame(framed);
    };
    const afterPaint = (beganAt = performance.now()) => {
      if (asked !== undefined) return;
      this.beganAt = beganAt;
      this.frameAt = performance.now();
      asked = setTimeout(readPainted, 0);
    };
    // Rows that came before this frame are laid out in it, also where they leave the list's size as
    // it was, which no observer tells of.
    const framed = (beganAt: number) => {
      this.landing = false;
      afterPaint(beganAt);
    };
    const begin = () => {
      if (this.reading) return false;
      this.reading = true;
      this.readBeganAt = this.readAt = this.movedAt = performance.now();
      // Drawn while no frame was read, so it is no part of the first that is.
      this.drawMs = 0;
      return true;
    };
    this.wake = () => {
      if (begin()) requestAnimationFrame(framed);
    };
    // The browser tells of a scroll or a new size inside the frame that shows it. Waiting for the
    // next frame would miss a move that is taken back there.
    const shown = () => {
      begin();
      afterPaint();
    };
    const listening = new AbortController();
    const { signal } = listening;
    const pressed = (event: KeyboardEvent) => {
      const at = performance.now();
      this.input = { kind: "key", at };
      this.turns(turnOfKey(event, scroller)?.deltaY ?? 0, at);
    };
    const pointed = () => {
      this.input = { kind: "pointer", at: performance.now() };
    };
    const quiet = { capture: true, passive: true, signal };
    scroller.addEventListener("scroll", shown, { passive: true, signal });
    const turned = ({ timeStamp, deltaY }: WheelEvent) => {
      const at = performance.now();
      this.input = { kind: "wheel", at };
      this.turns(deltaY, at);
      this.scroll?.wheel({ at, ageMs: at - timeStamp, delta: deltaY }, Date.now());
      // A wheel that moves nothing still ends with the frames after it.
      this.wake();
    };
    scroller.addEventListener("wheel", turned, quiet);
    globalThis.addEventListener("keydown", pressed, quiet);
    globalThis.addEventListener("pointerdown", pointed, quiet);
    const resized = new ResizeObserver(() => {
      // Told after a frame's layout and before its paint, so what stands now is what it shows.
      this.landing = false;
      shown();
    });
    resized.observe(scroller);
    resized.observe(flow);
    this.wake();
    return () => {
      stopped = true;
      clearTimeout(asked);
      this.reading = false;
      this.wake = () => undefined;
      listening.abort();
      resized.disconnect();
      this.keep(this.moves.end());
      this.keepJump(this.jumps.end(performance.now()));
      this.keepScroll(this.scroll?.end());
      this.scroll = null;
      this.place.clear();
    };
  }

  private wake: () => void = () => undefined;

  /** Reads one frame, and returns whether the next one should be read too. */
  private read(scroller: HTMLElement, flow: HTMLElement): boolean {
    const now = performance.now();
    const before = this.place;
    const place = this.spare;
    place.fill(scroller, flow);
    // Rows that land between a frame and its reading stand where no frame shows them: the dock's
    // room and the rows' heights are measured in the next one, before it paints (pli_0093e867).
    if (this.landing) place.clear();
    this.place = place;
    this.spare = before;
    if (before.rows.length > 0) {
      const shift = shiftBetween(before, place);
      if (shift !== 0 || place.top !== before.top || place.list !== before.list) this.movedAt = now;
      const { kind, at } = this.input;
      const frame: ViewFrame = {
        atMs: now,
        clockMs: Date.now(),
        gapMs: Math.max(this.beganAt - this.readBeganAt, now - this.readAt),
        shift,
        topBefore: before.top,
        top: place.top,
        written: this.written,
        endBefore: before.end,
        end: place.end,
        live: before.end - before.top <= END_PX,
        rowsBefore: this.rowsBefore,
        rowsAfter: this.rowsAfter,
        listChange: place.list - before.list,
        viewChange: place.view - before.view,
        input: kind,
        inputAgoMs: kind === "none" ? 0 : now - at,
        openForMs: now - this.openedAt,
      };
      this.keep(this.moves.take(frame));
      const atEnd = place.end - place.top <= END_PX;
      this.keepJump(this.jumps.take(frame, { shown: this.jumpDrawn, atEnd, left: this.left }));
      // Told by the showing it led to, and not again by one that something else brings.
      if (this.held && !this.jumpDrawn) this.left = null;
    }
    const scroll = this.scroll?.frame({
      at: now,
      paintMs: now - this.frameAt,
      drawMs: this.drawMs,
      top: place.top,
      written: this.written,
      list: place.list,
      rowsBefore: this.rowsBefore,
      rowsAfter: this.rowsAfter,
      mounted: place.rows.filter((row) => !before.rows.includes(row)).length,
    });
    this.keepScroll(scroll);
    before.clear();
    this.readBeganAt = this.beganAt;
    this.readAt = now;
    this.written = this.rowsBefore = this.rowsAfter = this.drawMs = 0;
    this.reading =
      this.landing ||
      now - this.movedAt <= STILL_MS ||
      this.moves.waits ||
      this.scroll?.turning === true;
    return this.reading;
  }

  private keepScroll(scroll: PageScroll | null | undefined): void {
    if (scroll) this.scrolls.record(scroll);
  }

  private keep(move: ViewMove | null): void {
    if (move !== null) this.log.record(move);
  }

  private keepJump(shown: JumpShown | null): void {
    if (shown !== null) this.log.jumpShown(shown);
  }
}

/**
 * Records the moves of the conversation's view that no reader made, and what the page did during each
 * scroll a reader made. `scroller` scrolls and `flow` holds the mounted rows; the list writes its
 * scroll through `writes` and tells each commit's rows to `rowsShown` and each judgment of its end to
 * `judged`, and "Jump to latest" takes `jump` as its ref. Called first in the render that draws the
 * conversation, it times that draw until `useDrawRecorded`.
 */
export function useViewMoves(
  scroller: RefObject<HTMLElement | null>,
  flow: RefObject<HTMLElement | null>,
): Pick<ViewWatch, "writes" | "rowsShown" | "judged" | "jump" | "drawn"> {
  const log = useViewMoveLog();
  const scrolls = usePageScrollLog();
  const [watch] = useState(() => new ViewWatch(log, scrolls));
  watch.begins();
  useLayoutEffect(() => {
    if (scroller.current === null || flow.current === null) return;
    return watch.start(scroller.current, flow.current);
  }, [watch, scroller, flow]);
  return watch;
}

/**
 * Tells the record of each commit that draws the conversation, with the items `shown`. Called last
 * in that render, so its layout effects run after every other one and the draw's time holds them.
 */
export function useDrawRecorded(
  { rowsShown, drawn }: Pick<ViewWatch, "rowsShown" | "drawn">,
  shown: readonly ConversationItem[],
): void {
  useLayoutEffect(() => rowsShown(shown), [rowsShown, shown]);
  useLayoutEffect(drawn);
}
