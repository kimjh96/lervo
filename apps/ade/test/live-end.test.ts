import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readersScroll,
  standsAtEnd,
} from "../src/features/conversation/view/conversation-list/live-end";

/** The callbacks waiting for the next frame. */
let frames: FrameRequestCallback[] = [];
const nextFrame = () => {
  const due = frames;
  frames = [];
  for (const run of due) run(0);
};
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
});
afterEach(() => vi.unstubAllGlobals());

/** Where a 600 px view of a 1,000 px conversation scrolls to at its end. */
const END = 400;

describe("standsAtEnd", () => {
  it("counts a scroll past the end as the end, not as a scroll up", () => {
    expect(standsAtEnd(END + 36, END)).toBe(true);
  });

  it("keeps a fractional rest at the end at the end", () => {
    expect(standsAtEnd(END - 0.5, END)).toBe(true);
    expect(standsAtEnd(END, END)).toBe(true);
  });

  it("counts a scroll up of more than 4 px as leaving the end", () => {
    expect(standsAtEnd(END - 4, END)).toBe(true);
    expect(standsAtEnd(END - 5, END)).toBe(false);
    expect(standsAtEnd(END - 120, END)).toBe(false);
  });

  it("counts a conversation shorter than its view as standing at its end", () => {
    expect(standsAtEnd(0, 0)).toBe(true);
  });
});

describe("readersScroll", () => {
  /** A 600 px view at the end of a 1,000 px conversation, whose list writes distances. */
  const atEnd = () => {
    const element = { scrollTop: END, clientHeight: 600, scrollHeight: END + 600 };
    const list = { scrollElement: element, scrollOffset: END };
    const reader = readersScroll();
    type Write = Parameters<typeof reader.writes>[0];
    const write = reader.writes((distance, { adjustments = distance }) => {
      element.scrollTop += adjustments;
    });
    reader.standsAt(element.scrollTop);
    return {
      element,
      write: (distance: number) => write(distance, {}, list as Parameters<Write>[2]),
      /** The list corrects its scroll by `by` px, which goes no farther than its end. */
      correct: (by: number) => {
        const adjustments = Math.min(by, element.scrollHeight - 600 - element.scrollTop);
        write(list.scrollOffset, { adjustments }, list as Parameters<Write>[2]);
      },
      /** The list corrects its scroll by `by` px before it is laid out that much longer. */
      correctAhead: (by: number) => {
        const from = list.scrollOffset;
        list.scrollOffset += by;
        const cutOff = reader.writes(() => {
          element.scrollTop = Math.min(from + by, element.scrollHeight - 600);
        });
        const told = { ...list, scrollOffset: from };
        cutOff(from, { adjustments: by }, told as Parameters<Write>[2]);
      },
      /** The reader scrolls up by `by` px, which the list hears. */
      scrollUp: (by: number) => {
        element.scrollTop -= by;
        list.scrollOffset = element.scrollTop;
        reader.heard(element as HTMLElement);
      },
      hear: () => reader.heard(element as HTMLElement),
      /** A wheel that turns up by 3 px, and sideways by `deltaX`. */
      turnUp: (scrollsList: () => boolean = () => true, deltaX = 0) => {
        reader.turns(element as HTMLElement, { deltaX, deltaY: -3 }, scrollsList, vi.fn());
      },
      /** A wheel that turns down by 3 px. */
      turnDown: (scrollsList: () => boolean = () => true, onOver: () => void = vi.fn()) => {
        reader.turns(element as HTMLElement, { deltaX: 0, deltaY: 3 }, scrollsList, onOver);
      },
      wentUp: () => reader.wentUp(element as HTMLElement),
      place: () => reader.placeOf(element as HTMLElement),
      rests: () => reader.rests(element as HTMLElement),
      dueEnd: () => reader.dueEnd(),
      /** The list is laid out as long as it is. */
      lay: () => {
        reader.laidOut(element as HTMLElement, element.scrollHeight - element.clientHeight);
      },
      stands: () => {
        reader.standsAt(element.scrollTop);
      },
      /** The list grows by `by` px and is written to its new end. */
      follow: (by: number) => {
        element.scrollHeight += by;
        write(by, {}, list as Parameters<Write>[2]);
      },
    };
  };

  it("counts one pixel up as the reader's", () => {
    const { element, wentUp } = atEnd();
    expect(wentUp()).toBe(false);
    element.scrollTop -= 1;
    expect(wentUp()).toBe(true);
  });

  it("counts no move the list wrote, and keeps the reader's across it", () => {
    const { element, write, wentUp } = atEnd();
    write(-30);
    expect(wentUp()).toBe(false);
    element.scrollTop -= 1;
    write(24);
    expect(wentUp()).toBe(true);
  });

  it("counts a view held at the end of a list that became shorter as no scroll up", () => {
    const { element, wentUp } = atEnd();
    element.scrollHeight -= 50;
    element.scrollTop -= 50;
    expect(wentUp()).toBe(false);
  });

  it("counts a view held at a shorter list's end as no scroll up once the list grows again", () => {
    const { element, write, wentUp } = atEnd();
    element.scrollHeight -= 2;
    element.scrollTop -= 2;
    // The list writes itself to that end, which moves nothing, and a row arrives before the next.
    write(0);
    element.scrollHeight += 66;
    expect(wentUp()).toBe(false);
    element.scrollTop -= 1;
    expect(wentUp()).toBe(true);
  });

  it("counts a view held at a shorter list's laid out end as no scroll up in a longer one", () => {
    const { element, wentUp, lay } = atEnd();
    element.scrollHeight -= 60;
    element.scrollTop -= 60;
    lay();
    element.scrollHeight += 55;
    expect(wentUp()).toBe(false);
  });

  it("keeps a reader's scroll up as the list is laid out shorter, then longer", () => {
    const { element, hear, wentUp, lay } = atEnd();
    element.scrollTop -= 100;
    hear();
    element.scrollHeight -= 160;
    element.scrollTop = END - 160;
    lay();
    element.scrollHeight += 100;
    expect(wentUp()).toBe(true);
  });

  it("has a view stand at the shorter end the list wrote it to, until it is laid out again", () => {
    const { element, correct, dueEnd, lay } = atEnd();
    lay();
    element.scrollHeight -= 26;
    element.scrollTop -= 26;
    correct(0);
    element.scrollHeight += 66;
    expect(dueEnd()).toBe(END - 26);
    lay();
    expect(dueEnd()).toBe(END + 40);
  });

  it("has a reader who scrolled up stand at the end laid out, not a shorter one", () => {
    const { element, correct, dueEnd, lay } = atEnd();
    lay();
    element.scrollTop -= 100;
    element.scrollHeight -= 26;
    correct(0);
    expect(dueEnd()).toBe(END);
  });

  it("keeps a reader above the end of a list that became shorter than where they stood", () => {
    const { element, hear, wentUp, place, lay, rests } = atEnd();
    lay();
    element.scrollTop -= 120;
    hear();
    // The browser takes them up to the new end, and no scroll has told it yet.
    element.scrollHeight -= 200;
    element.scrollTop = END - 200;
    expect(wentUp()).toBe(true);
    expect(place()).toBe(END - 320);
    expect(rests()).toBe(false);
    hear();
    expect(wentUp()).toBe(false);
    expect(place()).toBe(END - 200);
  });

  it("keeps a reader above the end of a list that became shorter to just where they stand", () => {
    const { element, hear, wentUp, place, lay } = atEnd();
    // A row grows under a reader who left the end, and they wheel down to where the end was. The
    // list then gives back the height it held for a row above, before it writes their place.
    element.scrollHeight += 164;
    lay();
    hear();
    expect(wentUp()).toBe(false);
    element.scrollHeight -= 164;
    expect(place()).toBe(END - 164);
    expect(standsAtEnd(place(), END)).toBe(false);
  });

  it("leaves a reader where they stand when a list that became shorter still ends below them", () => {
    const { element, hear, place, lay } = atEnd();
    element.scrollHeight += 1000;
    lay();
    hear();
    element.scrollHeight -= 200;
    expect(place()).toBe(END);
  });

  it("takes a reader to stand at a shorter list's end once a frame passes with no word of them", () => {
    const { element, hear, place, lay } = atEnd();
    element.scrollHeight += 164;
    lay();
    hear();
    element.scrollHeight -= 164;
    lay();
    nextFrame();
    expect(place()).toBe(END);
  });

  it("counts what corrections took the view up as no reader's distance once the list is shorter", () => {
    const { element, correct, wentUp, place, rests } = atEnd();
    // Nobody scrolls: a row above measures 7 px less, and then the list lets go of 30 px.
    correct(-7);
    element.scrollHeight -= 30;
    element.scrollTop = END - 30;
    expect(wentUp()).toBe(false);
    expect(place()).toBe(END - 30);
    expect(rests()).toBe(true);
  });

  it("takes the list's write of a reader's place in a shorter list as that place", () => {
    const { element, hear, correct, wentUp, place, lay, rests } = atEnd();
    lay();
    element.scrollTop -= 120;
    hear();
    element.scrollHeight -= 200;
    element.scrollTop = END - 200;
    correct(-120);
    expect(wentUp()).toBe(true);
    expect(place()).toBe(END - 320);
    expect(rests()).toBe(false);
  });

  it("takes a place told from before the list's write as the list's, in the frames it can come", () => {
    const { element, follow, wentUp, place } = atEnd();
    follow(34);
    nextFrame();
    nextFrame();
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
    expect(place()).toBe(END + 34);
  });

  it("knows each place of several writes in one frame", () => {
    const { element, follow, wentUp } = atEnd();
    follow(12);
    follow(16);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
    element.scrollTop = END + 12;
    expect(wentUp()).toBe(false);
  });

  it("knows the place from before a list that became shorter and then longer", () => {
    const { element, follow, wentUp } = atEnd();
    element.scrollHeight -= 4;
    element.scrollTop -= 4;
    follow(45);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
  });

  it("keeps a reader above the end whom corrections take to where the list would have had the view", () => {
    const { element, correct, hear, wentUp, place } = atEnd();
    element.scrollTop -= 34;
    hear();
    element.scrollHeight += 200;
    correct(34);
    correct(34);
    expect(place()).toBe(END + 34);
    expect(wentUp()).toBe(true);
  });

  it("keeps no place from before a reader scrolled up for where corrections take them", () => {
    const { element, follow, correct, hear, wentUp } = atEnd();
    follow(34);
    element.scrollTop -= 68;
    hear();
    element.scrollHeight += 200;
    correct(34);
    expect(element.scrollTop).toBe(END);
    expect(wentUp()).toBe(true);
  });

  it("keeps a reader above the end whom a correction takes to it before the list is laid out longer", () => {
    // Cut off twice, reached whole and then cut off, cut off by 2 px, and 2 px short of the end.
    for (const up of [10, 34, 66, 70]) {
      const { element, correct, hear, wentUp, rests, lay } = atEnd();
      lay();
      element.scrollTop -= up;
      hear();
      // Two rows above became 34 px taller.
      correct(34);
      correct(34);
      element.scrollHeight += 68;
      expect(wentUp()).toBe(true);
      expect(rests()).toBe(false);
      lay();
      nextFrame();
      expect(rests()).toBe(false);
      expect(wentUp()).toBe(true);
    }
  });

  it("counts a scroll up right after a write as the reader's, from the first pixel", () => {
    const { element, follow, wentUp, place } = atEnd();
    follow(34);
    element.scrollTop -= 1;
    expect(wentUp()).toBe(true);
    expect(place()).toBe(END + 33);
  });

  it("moves the view from where it stands by a write made while an old place is told", () => {
    const { element, follow, wentUp, place } = atEnd();
    follow(34);
    element.scrollTop = END;
    // The write goes by distance from the place told, and ends at the new end.
    follow(40);
    element.scrollTop = END + 40;
    expect(place()).toBe(END + 40);
    expect(wentUp()).toBe(false);
  });

  it("takes a place told late within the end's own reach as the list's too", () => {
    const { element, follow, wentUp } = atEnd();
    follow(3);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
  });

  /** How many frames an old place can be told in, since the view left it or a scroll told it. */
  const TOLD = 4;

  it("takes a place the view was moved from as the reader's once those frames have passed", () => {
    const { element, follow, wentUp } = atEnd();
    follow(34);
    element.scrollTop = END;
    for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
    expect(wentUp()).toBe(false);
    nextFrame();
    expect(wentUp()).toBe(true);
  });

  it("takes a place the view was moved from as the reader's once the wheel turned up", () => {
    const { element, follow, turnUp, wentUp, place } = atEnd();
    follow(34);
    turnUp();
    element.scrollTop = END;
    expect(wentUp()).toBe(true);
    expect(place()).toBe(END);
  });

  it("reads past the places of the list's moves after the wheel turned up", () => {
    const { element, follow, turnUp, place } = atEnd();
    turnUp();
    follow(34);
    element.scrollTop = END;
    expect(place()).toBe(END + 34);
    // The wheel counts as the reader's by now, though no scroll moved the view from the list's place.
    element.scrollTop = END + 34;
    follow(34);
    element.scrollTop = END + 34;
    expect(place()).toBe(END + 68);
  });

  it("keeps a reader up as corrections bring them where the view would have stood", () => {
    const { element, correct, lay, rests, scrollUp, wentUp } = atEnd();
    lay();
    scrollUp(68);
    element.scrollHeight += 200;
    lay();
    correct(34);
    correct(34);
    expect(element.scrollTop).toBe(END);
    expect(wentUp()).toBe(true);
    expect(rests()).toBe(false);
  });

  it("counts a wheel up as the reader's before a scroll shows it, until the view stands at the end", () => {
    const { turnUp, wentUp, stands } = atEnd();
    turnUp();
    expect(wentUp()).toBe(true);
    stands();
    expect(wentUp()).toBe(false);
  });

  it("takes back a wheel up that no scroll showed once the wheel turns down", () => {
    const { turnUp, turnDown, wentUp } = atEnd();
    turnUp();
    turnDown(() => false);
    expect(wentUp()).toBe(true);
    turnDown();
    expect(wentUp()).toBe(false);
  });

  it("keeps a scroll up that a scroll showed when the wheel turns down", () => {
    const { element, turnUp, turnDown, wentUp } = atEnd();
    turnUp();
    element.scrollTop -= 9;
    turnDown();
    expect(wentUp()).toBe(true);
  });

  it("reads a wheel up from the place alone once a scroll has shown it", () => {
    const { element, turnUp, hear, wentUp } = atEnd();
    turnUp();
    element.scrollTop -= 3;
    hear();
    element.scrollTop += 3;
    expect(wentUp()).toBe(false);
  });

  it("counts a wheel that goes more sideways than up only once a scroll shows it", () => {
    const { element, turnUp, wentUp } = atEnd();
    turnUp(() => true, 12);
    expect(wentUp()).toBe(false);
    element.scrollTop -= 3;
    expect(wentUp()).toBe(true);
  });

  it("counts no wheel up in a list that stands at its top", () => {
    const { element, turnUp, wentUp } = atEnd();
    element.scrollHeight = 600;
    element.scrollTop = 0;
    turnUp();
    expect(wentUp()).toBe(false);
  });

  it("reads past a place it was moved from after a wheel that a block inside the list took", () => {
    const { element, follow, turnUp, wentUp, place } = atEnd();
    follow(34);
    turnUp(() => false);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
    expect(place()).toBe(END + 34);
  });

  it("takes no place told above for a reader's scroll up just after a wheel down", () => {
    const { element, turnDown, hear, wentUp, place, lay, rests } = atEnd();
    lay();
    turnDown();
    element.scrollTop = END - 49;
    hear();
    expect(wentUp()).toBe(false);
    expect(place()).toBe(END);
    expect(rests()).toBe(true);
  });

  it("takes a place above for the reader's once the frames since the wheel down have passed", () => {
    const { element, turnDown, wentUp } = atEnd();
    turnDown();
    nextFrame();
    turnDown();
    element.scrollTop = END - 49;
    // Counted from the last wheel, not from the first.
    for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
    expect(wentUp()).toBe(false);
    nextFrame();
    expect(wentUp()).toBe(true);
  });

  it("says once that the turn down is over, by when a place above is the reader's", () => {
    const { element, turnDown, wentUp } = atEnd();
    const over = vi.fn(() => wentUp());
    turnDown(undefined, over);
    nextFrame();
    turnDown(undefined, over);
    element.scrollTop = END - 200;
    for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
    expect(over).not.toHaveBeenCalled();
    nextFrame();
    expect(over).toHaveBeenCalledOnce();
    expect(over).toHaveReturnedWith(true);
  });

  it("says nothing of a turn down that a turn up ended", () => {
    const { turnDown, turnUp } = atEnd();
    const over = vi.fn();
    turnDown(undefined, over);
    turnUp();
    for (let passed = 0; passed < TOLD; passed += 1) nextFrame();
    expect(over).not.toHaveBeenCalled();
  });

  it("takes a place above for the reader's at once when the wheel turns up after one down", () => {
    const { element, turnDown, turnUp, wentUp, place } = atEnd();
    turnDown();
    turnUp();
    element.scrollTop = END - 3;
    expect(wentUp()).toBe(true);
    expect(place()).toBe(END - 3);
  });

  it("reads a place above from a sideways swipe up after a wheel down, as a scroll shows it", () => {
    const { element, turnDown, turnUp, wentUp } = atEnd();
    turnDown();
    turnUp(() => true, 12);
    element.scrollTop = END - 3;
    expect(wentUp()).toBe(true);
  });

  it("reads the place of a reader whose wheel down a block inside the list took", () => {
    const { element, turnUp, turnDown, place } = atEnd();
    turnUp();
    turnDown(() => false);
    element.scrollTop = END - 3;
    expect(place()).toBe(END - 3);
  });

  it("follows a reader who wheels down in a list that became longer", () => {
    const { element, turnDown, place } = atEnd();
    element.scrollHeight += 60;
    turnDown();
    element.scrollTop = END + 30;
    expect(place()).toBe(END + 30);
  });

  it("keeps a reader who had scrolled up where they stand as they wheel back down", () => {
    const { element, turnDown, hear, wentUp, place } = atEnd();
    element.scrollTop = END - 300;
    hear();
    turnDown();
    element.scrollTop = END - 200;
    hear();
    expect(wentUp()).toBe(true);
    expect(place()).toBe(END - 200);
  });

  it("asks whose a wheel is only until one of the list's is known", () => {
    const { turnUp } = atEnd();
    const scrollsList = vi.fn(() => true);
    turnUp(scrollsList);
    turnUp(scrollsList);
    expect(scrollsList).toHaveBeenCalledOnce();
  });

  it("keeps the place the list's own corrections took the view up from", () => {
    const { correct, lay, rests, place, wentUp } = atEnd();
    lay();
    correct(-14);
    correct(27);
    correct(-19);
    expect(place()).toBe(END - 19);
    expect(rests()).toBe(true);
    expect(wentUp()).toBe(false);
  });

  it("takes a correction down off what those before it took the view up", () => {
    const { element, correct, lay, rests, place } = atEnd();
    lay();
    correct(-14);
    element.scrollHeight += 30;
    correct(30);
    lay();
    expect(place()).toBe(END + 16);
    expect(rests()).toBe(false);
  });

  it("keeps nothing of the corrections once the list goes to a place it was asked for", () => {
    const { correct, write, lay, rests } = atEnd();
    lay();
    correct(-14);
    write(-4);
    expect(rests()).toBe(false);
  });

  it("keeps nothing of the corrections once the reader scrolls up", () => {
    const { element, correct, hear, lay, rests } = atEnd();
    lay();
    correct(-14);
    element.scrollTop -= 1;
    hear();
    expect(rests()).toBe(false);
    // The list becomes so much shorter that where the reader stands is its end.
    element.scrollHeight -= 15;
    hear();
    expect(rests()).toBe(true);
  });

  describe("under corrections written before the list is laid out longer", () => {
    /** How far each of the four rows above grew as its speaker was named (pli_d6b91da0). */
    const NAMED = 34;
    /** How much longer the list becomes: by those four, and by the message that joined. */
    const LONGER = 4 * NAMED + 79;

    it.each([5, 10, 40, 60, 75])("keeps a reader %i px above the end above it", (above) => {
      const { element, correctAhead, lay, rests, scrollUp, wentUp } = atEnd();
      lay();
      scrollUp(above);
      for (let row = 0; row < 4; row += 1) correctAhead(NAMED);
      expect(rests()).toBe(false);
      expect(wentUp()).toBe(true);
      element.scrollHeight += LONGER;
      expect(rests()).toBe(false);
      // The list writes what the browser cut off, now that it is long enough.
      correctAhead(0);
      lay();
      expect(element.scrollTop).toBe(END - above + 4 * NAMED);
      expect(rests()).toBe(false);
      expect(wentUp()).toBe(true);
    });

    it("keeps one that a correction brings just short of the old end above it", () => {
      const { correctAhead, lay, rests, scrollUp } = atEnd();
      lay();
      scrollUp(NAMED + 2);
      correctAhead(NAMED);
      expect(rests()).toBe(false);
    });

    // Rows that grew by themselves had made the element longer before the list was laid out anew.
    it("keeps one that a correction takes past the end last laid out above the end", () => {
      const { element, correct, lay, rests, scrollUp } = atEnd();
      lay();
      scrollUp(40);
      element.scrollHeight += 200;
      correct(NAMED);
      correct(NAMED);
      expect(element.scrollTop).toBe(END - 40 + 2 * NAMED);
      expect(rests()).toBe(false);
    });

    it("lets a view that stood at the end rest there", () => {
      const { correctAhead, lay, rests } = atEnd();
      lay();
      correctAhead(NAMED);
      expect(rests()).toBe(true);
    });

    it("has a reader stand where the scroll says once the layout had its time to come", () => {
      const { correctAhead, lay, rests, scrollUp } = atEnd();
      lay();
      scrollUp(10);
      correctAhead(NAMED);
      for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
      expect(rests()).toBe(false);
      nextFrame();
      expect(rests()).toBe(true);
    });

    it("waits anew from each correction", () => {
      const { correctAhead, lay, rests, scrollUp } = atEnd();
      lay();
      scrollUp(10);
      correctAhead(NAMED);
      nextFrame();
      correctAhead(NAMED);
      for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
      expect(rests()).toBe(false);
    });

    it("leaves where the reader stands to the scroll once it tells another place", () => {
      const { element, correctAhead, lay, place, rests, scrollUp } = atEnd();
      lay();
      scrollUp(10);
      correctAhead(NAMED);
      element.scrollTop -= 100;
      expect(place()).toBe(END - 100);
      element.scrollHeight -= 100;
      lay();
      expect(rests()).toBe(true);
    });

    it("has a reader who goes to the end meanwhile stand there", () => {
      const { correctAhead, lay, rests, scrollUp, write } = atEnd();
      lay();
      scrollUp(10);
      correctAhead(NAMED);
      write(0);
      expect(rests()).toBe(true);
    });
  });

  it("counts those frames again from a scroll that still tells the old place", () => {
    const { element, follow, hear, wentUp } = atEnd();
    follow(34);
    element.scrollTop = END;
    for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
    hear();
    for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
    expect(wentUp()).toBe(false);
    nextFrame();
    expect(wentUp()).toBe(true);
  });
});
