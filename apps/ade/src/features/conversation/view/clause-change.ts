// How the status line's sentence changes, as pure evaluation (ADE motion, "Working status"): which
// clauses stay, change, leave, or arrive, where a clause that leaves keeps its place, what the
// separator after each place does in the first half, and how long the places take to move.
// `Clauses.tsx` plays the result on the line's one clock.
import { motion } from "../../../design/generated/motion";
import type { SentencePart } from "../model/line-content";

export interface Item {
  readonly key: string;
  readonly kind: SentencePart["kind"];
  readonly text: string;
  readonly comma: boolean;
}

/** One clause in the first half: what it still shows, and what becomes of it. */
export interface Going {
  readonly key: string;
  /** The words still on screen; nothing for a clause that arrives. */
  readonly shown: Item | null;
  /** What its place holds while the old words go: those words, or an arriving clause's new ones, unseen. */
  readonly held: Item;
  readonly fate: "stays" | "changes" | "leaves" | "arrives";
}

/** What the separator after a place does in the first half. */
export type After = "whole" | "fades" | "hidden";

export type Phase =
  | { readonly kind: "still"; readonly items: readonly Item[] }
  | {
      readonly kind: "out";
      readonly going: readonly Going[];
      readonly next: readonly Item[];
      /** The clauses whose words are not on screen as this half starts. */
      readonly unseen: ReadonlySet<string>;
      /** The separator after each place that has one, by the place's key. */
      readonly after: ReadonlyMap<string, After>;
    }
  | {
      readonly kind: "in";
      readonly items: readonly Item[];
      /** The clauses whose words, and whose separators, fade in. */
      readonly words: ReadonlySet<string>;
      readonly commas: ReadonlySet<string>;
    };

export const itemsOf = (form: readonly SentencePart[]): Item[] =>
  form.map((part, at) => ({ key: part.key, kind: part.kind, text: part.text, comma: at > 0 }));

export const same = (a: readonly Item[], b: readonly Item[]) =>
  a.length === b.length &&
  a.every((item, at) => {
    const other = b[at];
    return (
      other !== undefined &&
      item.key === other.key &&
      item.text === other.text &&
      item.comma === other.comma
    );
  });

/** The new clauses in order, each clause that leaves kept after the clause it followed. */
export function going(old: readonly Item[], next: readonly Item[]): Going[] {
  const result: Going[] = next.map((item) => {
    const was = old.find((each) => each.key === item.key);
    if (was === undefined) return { key: item.key, shown: null, held: item, fate: "arrives" };
    return {
      key: item.key,
      shown: was,
      held: was,
      fate: was.text === item.text ? "stays" : "changes",
    };
  });
  old.forEach((item, at) => {
    if (next.some((each) => each.key === item.key)) return;
    const before = old
      .slice(0, at)
      .findLast((each) => result.some((kept) => kept.key === each.key));
    const place =
      before === undefined ? 0 : result.findIndex((kept) => kept.key === before.key) + 1;
    result.splice(place, 0, { key: item.key, shown: item, held: item, fate: "leaves" });
  });
  return result;
}

/**
 * The separator after each place in the first half, which stands where the separator before the
 * next clause on screen stood. It stays whole only between words that show before the change and
 * after it, on both sides, and while its place has a clause after it in the new sentence; otherwise
 * it fades with what goes. One that was not on screen as the half starts stays unseen.
 */
export function separatorsOf(
  clauses: readonly Going[],
  next: readonly Item[],
  unseen: ReadonlySet<string>,
  unseenAfter: ReadonlySet<string>,
): Map<string, After> {
  const result = new Map<string, After>();
  const steady = (clause: Going) => clause.fate === "stays" && !unseen.has(clause.key);
  clauses.forEach((clause, at) => {
    const later = clauses.slice(at + 1);
    if (clause.fate === "arrives" || later.every((each) => each.fate === "arrives")) return;
    const index = next.findIndex((item) => item.key === clause.key);
    if (unseenAfter.has(clause.key)) result.set(clause.key, "hidden");
    else if (
      index !== -1 &&
      index < next.length - 1 &&
      clauses.slice(0, at + 1).some(steady) &&
      later.some(steady)
    )
      result.set(clause.key, "whole");
    else result.set(clause.key, "fades");
  });
  return result;
}

/** The new clauses whose separator after them is not whole once the first half ends. */
export const unseenAfterOf = (next: readonly Item[], after: ReadonlyMap<string, After>) =>
  new Set(
    next
      .slice(0, -1)
      .filter((item) => after.get(item.key) !== "whole")
      .map((item) => item.key),
  );

export const outOf = (
  old: readonly Item[],
  next: readonly Item[],
  unseen: ReadonlySet<string>,
  unseenAfter: ReadonlySet<string>,
): Phase => {
  const clauses = going(old, next);
  return {
    kind: "out",
    going: clauses,
    next,
    unseen,
    after: separatorsOf(clauses, next, unseen, unseenAfter),
  };
};

/**
 * Whether the latest sentence brings back words this first half faded out. The line then finishes
 * the change it started and shows the latest after it, as a fast host does, instead of turning
 * back to words that just went, which would blink them (rule 3).
 */
export const bringsBack = (phase: Extract<Phase, { kind: "out" }>, latest: readonly Item[]) =>
  phase.going.some(
    (clause) =>
      (clause.fate === "changes" || clause.fate === "leaves") &&
      !phase.unseen.has(clause.key) &&
      latest.some((item) => item.key === clause.key && item.text === clause.shown?.text),
  );

/** The fastest a place moves, in px per ms: at the easing's steepest, under 12 px a frame. */
const MOVE_SPEED = 0.45;

/**
 * How long the places take to move `distance`: as long as the old words take to go, so the new
 * ones follow at once, and longer only where that would move faster than a person can follow, up
 * to `change` and `enter` together, the time a change of words takes.
 */
export const moveMsOf = (distance: number): number =>
  Math.min(motion.changeMs + motion.enterMs, Math.max(motion.changeMs, distance / MOVE_SPEED));
