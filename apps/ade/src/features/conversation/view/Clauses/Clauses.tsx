// The status line's sentence: its clauses in one row, on one clock (Lervo ADE rooms, "The working
// line"; ADE motion, "Working status"). A clause that stays as it was never fades. At rest the
// separator before a clause belongs to the clause, and the first clause has none. A change crosses
// for every clause at once over `enter`: in each place the words that go fade out while the words
// that come fade in at its start edge, and every place moves to its new width, so a clause that
// leaves closes, one that arrives opens, and the rest slide. The opacities in a place share one
// easing and one clock, so they always add up to whole and no place stands empty (rule 3). While
// places move, each separator rides at the end of the place before it, so a place that closes cuts
// its separator before its words, and the separator between two clauses in both sentences stays
// whole while the gap after it closes (rule 6). A line that showed whole dwells before it changes
// (rule 2); newer words that come mid-change turn the crossing toward them from the opacities and
// widths on screen, so only the latest ever settles (rule 1). The ring beside the line takes the tone
// of the words that come, so it turns as they start to cross in, never beside the words they replace.

import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion } from "@lervo/design-tokens";
import { Text, reducedMotion } from "@lervo/ui";

import type { LineContent, SentencePart } from "../../model/line-content";
import { fitsIn } from "../../model/line-fit";
import {
  type Item,
  type Phase,
  crossingOf,
  itemsOf,
  retarget,
  returning,
  same,
} from "../clause-change";
import { fadedBelow, playCrossing } from "../clause-crossing";
import { cancelStarted } from "./started-animations";
import styles from "../status-sentence.module.css";
import { ClauseWords, toneOf } from "../ClauseWords";
import { ClauseCrossing } from "../ClauseCrossing";
import { ClauseComma } from "../ClauseComma";

/** Words come back from nearly gone only after the line shows the change whole, so they never blink. */
const FAINT = 0.5;

type Tone = LineContent["tone"];

/**
 * Tells `onTone` the tone of the words that show: a still line that shows what the records say
 * takes their tone, so one whose tone changes while its words stay takes it at once, and a crossing
 * takes the tone `coming` its words came with as they start to cross in.
 */
function useShownTone(
  phase: Phase,
  target: readonly Item[],
  tones: { coming: Tone; now: Tone },
  onTone: (tone: Tone) => void,
) {
  const { coming, now } = tones;
  const showsTarget = phase.kind === "still" && same(phase.items, target);
  useLayoutEffect(() => {
    if (phase.kind === "crossing") onTone(coming);
    else if (showsTarget) onTone(now);
  }, [phase, coming, now, showsTarget, onTone]);
}

/**
 * The clause whose words the room cuts in what `sentence` shows, or null, measured on them: while
 * they dwell or cross, the records, and the form `cut` was measured for, already say something else.
 * Its first words are that form's, and a sentence that crosses keeps what it last showed.
 */
function useShownCut(sentence: RefObject<HTMLSpanElement | null>, phase: Phase, cut: boolean) {
  const [shownCut, setShownCut] = useState(
    cut && phase.kind === "still" ? (phase.items.at(-1) ?? null) : null,
  );
  useLayoutEffect(() => {
    const shown = sentence.current;
    if (phase.kind !== "still" || shown === null) return;
    const measure = () => {
      const room = shown.getBoundingClientRect();
      const at = [...shown.children].findIndex(
        (clause) => !fitsIn(clause.getBoundingClientRect().right - room.left, room.width),
      );
      setShownCut(phase.items[at] ?? null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shown);
    return () => observer.disconnect();
    // `cut` changes when the words' own widths do, as when their font arrives.
  }, [sentence, phase, cut]);
  return shownCut;
}

/**
 * The sentence's clauses, changing to `form` on the line's one clock, and telling `onTone` the
 * `tone` of the words that show each time it changes.
 */
export function Clauses(props: {
  form: readonly SentencePart[];
  /** Whether the room cuts `form`, so its words stand still under an ellipsis. */
  cut: boolean;
  tone: Tone;
  onTone: (tone: Tone) => void;
}) {
  const target = itemsOf(props.form);
  const [phase, setPhase] = useState<Phase>({ kind: "still", items: target });
  // The tone of the words a crossing on its way brings in.
  const [coming, comeWith] = useState(props.tone);
  useShownTone(phase, target, { coming, now: props.tone }, props.onTone);
  const [dwelling, setDwelling] = useState(true);
  const sentence = useRef<HTMLSpanElement>(null);
  const shownCut = useShownCut(sentence, phase, props.cut);
  // The animations this sentence started, the only ones a change cancels.
  const started = useRef(new Set<Animation>());
  // The crossing on screen: its animations, and when it ends on the clock timers read.
  const crossing = useRef<{ phase: Phase; runs: Animation[]; ends: number } | null>(null);

  const settle = (items: readonly Item[], at: number) => {
    crossing.current = null;
    setDwelling(true);
    setPhase({ kind: "still", items, since: at });
  };

  // What a person has seen whole stays for `dwell` before a change replaces it (rule 2), counted
  // from when it showed whole, however late the line heard that its crossing ended.
  useEffect(() => {
    if (phase.kind !== "still") return;
    const now = performance.now();
    const left = Math.max(0, (phase.since ?? now) + motion.dwellMs - now);
    const timer = setTimeout(() => setDwelling(false), left);
    return () => clearTimeout(timer);
  }, [phase]);

  // A change starts from a still line once it dwelled. Under reduced motion it shows at once
  // (principle 9).
  if (phase.kind === "still" && !dwelling && !same(phase.items, target)) {
    comeWith(props.tone);
    if (reducedMotion()) {
      setDwelling(true);
      setPhase({ kind: "still", items: target });
    } else setPhase(crossingOf(phase.items, target));
  }

  // The crossing: every place moves to its new width and every words and separator to its new
  // opacity, each from where it shows, on one clock that ends at `enter`; it settles when all end.
  useLayoutEffect(() => {
    if (phase.kind !== "crossing" || sentence.current === null) return;
    const root = sentence.current;
    const runs = playCrossing(root, phase, () => cancelStarted(started.current, root));
    for (const run of runs) started.current.add(run);
    const ends = performance.now() + motion.enterMs;
    crossing.current = { phase, runs, ends };
    const next = phase.next;
    void Promise.all(runs.map((run) => run.finished)).then(
      () => {
        if (crossing.current?.phase === phase) settle(next, ends);
      },
      () => {},
    );
  }, [phase]);

  // Newer words that come mid-change turn the crossing toward them, so only the latest settles
  // (rule 1). A crossing that already ended on screen settles first, as a fast host would have heard
  // it, so the order of an end and a record never rests on the host's speed. Words that come back
  // from nearly gone wait for the change to show whole and dwell, since turning back to them would
  // blink them (rule 3).
  const wanted = JSON.stringify(target);
  useLayoutEffect(() => {
    const now = crossing.current;
    if (phase.kind !== "crossing" || now?.phase !== phase || same(phase.next, target)) return;
    if (now.runs.every((run) => run.playState === "finished")) {
      settle(phase.next, now.ends);
      return;
    }
    const faint = returning(phase.places, target).some(({ key, item }) =>
      fadedBelow(sentence.current, key, item, FAINT),
    );
    if (faint) return;
    // The words the crossing turns toward bring the tone the records give them now.
    comeWith(props.tone);
    if (reducedMotion()) settle(target, performance.now());
    else setPhase(retarget(phase.places, target));
    // `wanted` stands for `target`, which is a new array every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, wanted]);

  // Once still, nothing the transition set stays behind.
  useLayoutEffect(() => {
    if (phase.kind !== "still" || sentence.current === null) return;
    cancelStarted(started.current, sentence.current);
  }, [phase]);

  if (phase.kind === "crossing")
    return (
      <ClauseCrossing phase={phase} cut={props.cut} shownCut={shownCut !== null} ref={sentence} />
    );
  return (
    // The browser draws the ellipsis in this box's color, so it has that of the words it cuts.
    <Text
      ref={sentence}
      tone={toneOf(shownCut?.kind ?? "work")}
      className={shownCut === null ? styles.sentence : `${styles.sentence} ${styles.cut}`}
    >
      {phase.items.map((item) => (
        <span key={item.key} data-place={item.key} className={styles.clause}>
          <ClauseComma show={item.comma} />
          <span data-words="">
            <ClauseWords kind={item.kind} still={shownCut !== null}>
              {item.text}
            </ClauseWords>
          </span>
        </span>
      ))}
    </Text>
  );
}
