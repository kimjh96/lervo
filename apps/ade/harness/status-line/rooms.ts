// The status line in a room as wide as its sentence, give or take a part of a pixel: where a form
// just fits or just does not, which no scene's round width meets.
import { nextFit } from "../../src/features/conversation/model/line-fit";
import { at, none, r, type Records } from "./scene-records";

/** A sentence whose highlighted clause is its last, where the room's edge falls. */
const LAST_AT_WORK = r([at("Yuna", "", { needs: true }), at("Haru", "Searching")]);
/** Wider than every form of it. */
const WIDE_PX = 640;
/** What WebKit's layout may round the words' edge and the room's edge to: a 64th of a pixel each. */
const ROUNDED_PX = 2 / 64;

/** Whether words as wide as `width` are too wide for `room` by the line's own rule. */
const cutIn = (width: number, room: number): boolean =>
  nextFit({ key: "", stages: 0, index: 0, cut: false }, "", [width], room).cut;

/** The sentence the line shows: what holds the clauses' places. */
function shownSentence(): HTMLElement {
  const sentence = document.querySelector('[data-place=""] [data-place]')?.parentElement;
  if (sentence == null) throw new Error("the line shows no sentence");
  return sentence;
}

/** Every form of the sentence the line measures, laid out out of sight beside the shown one. */
const formsOf = () => [...(shownSentence().nextElementSibling?.children ?? [])];

/** Shows the line in rooms close to its forms' widths, through the page's `render`. */
export const roomsOf = (render: (records: Records, width: number) => void) => ({
  /** How many forms the sentence has. */
  forms(): number {
    render(LAST_AT_WORK, WIDE_PX);
    return formsOf().length;
  },
  /** Shows the line anew in a room `spare` pixels wider than its form `index`; negative is narrower. */
  show(index: number, spare: number): void {
    render(none, WIDE_PX);
    render(LAST_AT_WORK, WIDE_PX);
    const beside = WIDE_PX - shownSentence().getBoundingClientRect().width;
    const form = formsOf()[index]!.getBoundingClientRect().width;
    render(LAST_AT_WORK, beside + form + spare);
  },
  /**
   * The shown sentence's room and words, how far its last clause runs past the room, whether that is
   * more than the line's own rule lets fit, and whether a highlight sweeps across a clause of it.
   */
  read() {
    const sentence = shownSentence();
    const room = sentence.getBoundingClientRect();
    const over =
      (sentence.lastElementChild?.getBoundingClientRect().right ?? room.right) - room.right;
    return {
      room: room.width,
      over,
      cut: cutIn(room.width + over - ROUNDED_PX, room.width),
      text: (sentence.textContent ?? "").trim(),
      sweeps: sentence.querySelector("[aria-hidden=true]") !== null,
    };
  },
  /** Draws the sentence with no ellipsis, whatever its style asks for, or as its style says. */
  bare(on: boolean): void {
    shownSentence().style.textOverflow = on ? "clip" : "";
  },
});
