// The status line's sentence: its clauses in one row, on one clock (Lervo ADE rooms, "The working
// line"; ADE motion, "Working status"). A clause that stays as it was never fades. At rest the
// separator before a clause belongs to the clause, and the first clause has none. A change runs in
// two halves for every clause at once: first the words that go fade out over `change` while every
// place moves to its new width, so a clause that leaves closes, one that arrives opens empty, and
// the rest slide; then the new words fade in over `enter`, in places that no longer move. New words
// therefore never show cut off by a place still opening, and old words never show beside new ones
// (rule 3). One transition and one clock, so no part of the line can run ahead of another. Words
// still unseen when newer ones come for their place never show (rule 1). While places move, each
// separator rides at the end of the place before it, so a place that closes cuts its separator
// before its words, and the separator between two clauses that stay rests against the earlier one
// while the gap after it closes (rule 6). The ring beside the line takes the tone of the words that
// show, so it changes as new words come in, never beside the words they replace.
import { type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { motion } from "@lervo/design-tokens";
import { reducedMotion, SweepingWords } from "@lervo/ui";

import type { LineContent, SentencePart } from "../model/line-content";
import {
  type After,
  type Item,
  type Phase,
  bringsBack,
  itemsOf,
  outOf,
  same,
  unseenAfterOf,
} from "./clause-change";
import { cancelStarted } from "./started-animations";
import styles from "./StatusLine.module.css";

/** The elements under `root` that carry `attribute`, by its value. */
const elementsOf = (root: HTMLElement | null, attribute: string) =>
  new Map(
    [...(root?.querySelectorAll<HTMLElement>(`[${attribute}]`) ?? [])].map(
      (element) => [element.getAttribute(attribute) ?? "", element] as const,
    ),
  );

const fadeOf = (part: HTMLElement, from: string, to: number, duration: number) =>
  part.animate([{ opacity: from }, { opacity: to }], {
    duration,
    easing: motion.fadeEasing,
    fill: "forwards",
  });

type Tone = LineContent["tone"];

/**
 * Tells `onTone` the tone of the words that show: a still line that shows what the records say
 * takes their tone, so one whose tone changes while its words stay takes it at once, and a change
 * takes the tone `coming` its words came with as they fade in.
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
    if (phase.kind === "in") onTone(coming);
    else if (showsTarget) onTone(now);
  }, [phase, coming, now, showsTarget, onTone]);
}

/** Starts the first half of a change: the words that go fade out while every place moves. */
function firstHalf(root: HTMLElement | null, phase: Extract<Phase, { kind: "out" }>) {
  const runs: Animation[] = [];
  const places = elementsOf(root, "data-place");
  const measured = elementsOf(root, "data-candidate");
  const moves = phase.going.flatMap((clause) => {
    const element = places.get(clause.key);
    if (element === undefined) return [];
    // A clause that arrives opens from nothing; its new words wait in it unseen.
    const from = clause.fate === "arrives" ? 0 : element.getBoundingClientRect().width;
    const to =
      clause.fate === "leaves" ? 0 : (measured.get(clause.key)?.getBoundingClientRect().width ?? 0);
    return [{ clause, element, from, to }];
  });
  // Every place ends its move at `enter`, however far it goes, so the new words fade in at
  // `enter` in places that no longer move (ADE motion, "Working status").
  const duration = motion.enterMs;
  for (const { clause, element, from, to } of moves) {
    if (Math.abs(from - to) >= 0.5)
      runs.push(
        element.animate([{ width: `${from}px` }, { width: `${to}px` }], {
          duration,
          easing: motion.fadeEasing,
          fill: "forwards",
        }),
      );
    const words = element.querySelector<HTMLElement>("[data-words]");
    const after = element.querySelector<HTMLElement>("[data-after]");
    if ((clause.fate === "changes" || clause.fate === "leaves") && words !== null)
      runs.push(fadeOf(words, getComputedStyle(words).opacity, 0, motion.changeMs));
    if (phase.after.get(clause.key) === "fades" && after !== null)
      runs.push(fadeOf(after, getComputedStyle(after).opacity, 0, motion.changeMs));
  }
  return runs;
}

/**
 * The sentence's clauses, changing to `form` on the line's one clock, and telling `onTone` the
 * `tone` of the words that show each time it changes.
 */
export function Clauses(props: {
  form: readonly SentencePart[];
  tone: Tone;
  onTone: (tone: Tone) => void;
}) {
  const target = itemsOf(props.form);
  const [phase, setPhase] = useState<Phase>({ kind: "still", items: target });
  // The tone of the words a change on its way shows as they come in.
  const [coming, comeWith] = useState(props.tone);
  useShownTone(phase, target, { coming, now: props.tone }, props.onTone);
  const [dwelling, setDwelling] = useState(true);
  const sentence = useRef<HTMLSpanElement>(null);
  // The animations this sentence started, the only ones a change cancels.
  const started = useRef(new Set<Animation>());
  // The latest form, which the first half reads as it ends.
  const latest = useRef(target);
  const latestTone = useRef(props.tone);
  useEffect(() => {
    latest.current = target;
    latestTone.current = props.tone;
  });

  // What a person has seen whole stays for `dwell` before a change replaces it (rule 2).
  useEffect(() => {
    if (phase.kind !== "still") return;
    const timer = setTimeout(() => setDwelling(false), motion.dwellMs);
    return () => clearTimeout(timer);
  }, [phase]);

  // A change starts only from a still line; changes that come meanwhile wait, and only the latest
  // shows (rule 1). Under reduced motion it shows at once (principle 9).
  if (phase.kind === "still" && !dwelling && !same(phase.items, target)) {
    comeWith(props.tone);
    if (reducedMotion()) {
      setDwelling(true);
      setPhase({ kind: "still", items: target });
    } else setPhase(outOf(phase.items, target, new Set(), new Set()));
  }

  // First half: the words that go fade out while every place moves to its new width.
  useLayoutEffect(() => {
    if (phase.kind !== "out") return;
    const runs = firstHalf(sentence.current, phase);
    const next = phase.next;
    const words = new Set(
      phase.going
        .filter(
          (clause) =>
            clause.fate === "changes" || clause.fate === "arrives" || phase.unseen.has(clause.key),
        )
        .map((clause) => clause.key),
    );
    // A separator fades in where the one after the place before it is not whole.
    const unseenAfter = unseenAfterOf(next, phase.after);
    const commas = new Set(
      next
        .filter((_, at) => at > 0 && unseenAfter.has(next[at - 1]?.key ?? ""))
        .map((item) => item.key),
    );
    // Newer words that came meanwhile replace the ones not yet shown: the places move on to them
    // while nothing new shows, so only the latest ever does (rule 1). When they bring back words
    // that just faded, the change finishes first and the latest follows after `dwell`, so a slow
    // host that hears the fade end late shows what a fast one does (rule 3).
    // Words that come in bring the tone the records give them now; words that wait for a later
    // change keep the tone they came with.
    const go = () => {
      const now = latest.current;
      if (same(next, now)) {
        comeWith(latestTone.current);
        setPhase({ kind: "in", items: next, words, commas });
      } else if (reducedMotion() || bringsBack(phase, now))
        setPhase({ kind: "in", items: next, words, commas });
      else {
        comeWith(latestTone.current);
        setPhase(outOf(next, now, words, unseenAfter));
      }
    };
    for (const run of runs) started.current.add(run);
    if (runs.length === 0) go();
    else void Promise.all(runs.map((run) => run.finished)).then(go, () => {});
  }, [phase]);

  // Second half: the new words fade in, in places that no longer move.
  useLayoutEffect(() => {
    if (phase.kind !== "in") return;
    const runs: Animation[] = [];
    const places = elementsOf(sentence.current, "data-place");
    for (const item of phase.items) {
      const element = places.get(item.key);
      if (element === undefined) continue;
      cancelStarted(started.current, element);
      const words = element.querySelector<HTMLElement>("[data-words]");
      const comma = element.querySelector<HTMLElement>("[data-comma]");
      if (phase.words.has(item.key) && words !== null)
        runs.push(fadeOf(words, "0", 1, motion.enterMs));
      if (phase.commas.has(item.key) && comma !== null)
        runs.push(fadeOf(comma, "0", 1, motion.enterMs));
    }
    const end = () => {
      setDwelling(true);
      setPhase({ kind: "still", items: phase.items });
    };
    for (const run of runs) started.current.add(run);
    if (runs.length === 0) end();
    else void Promise.all(runs.map((run) => run.finished)).then(end, () => {});
  }, [phase]);

  // Once still, nothing the transition set stays behind.
  useLayoutEffect(() => {
    if (phase.kind !== "still" || sentence.current === null) return;
    cancelStarted(started.current, sentence.current);
  }, [phase]);

  if (phase.kind === "out") return <Moving phase={phase} ref={sentence} />;
  const fresh = phase.kind === "in" ? phase : null;
  return (
    <span ref={sentence} className={styles.sentence}>
      {phase.items.map((item) => (
        <span key={item.key} data-place={item.key} className={styles.clause}>
          <Words
            item={item}
            hideWords={fresh?.words.has(item.key) === true}
            hideComma={fresh?.commas.has(item.key) === true}
          />
        </span>
      ))}
    </span>
  );
}

/**
 * The sentence while its places move: each clause in its place, a clause that leaves still there
 * as it closes, and the new clauses measured unseen so each place knows the width it moves to.
 */
function Moving({
  phase,
  ref,
}: {
  phase: Extract<Phase, { kind: "out" }>;
  ref: Ref<HTMLSpanElement>;
}) {
  return (
    <span ref={ref} className={styles.sentence}>
      {phase.going.map((clause, at) => (
        <span
          key={clause.key}
          data-place={clause.key}
          className={styles.clause}
          data-moving=""
          // A clause that leaves with nothing after it that shows needs no clipping as it
          // closes, so its words and its separator fade alike.
          data-open-end={
            clause.fate === "leaves" &&
            phase.going.slice(at + 1).every((each) => each.shown === null)
              ? ""
              : undefined
          }
          // A clause whose words change keeps its separator at the end of its place as the place
          // moves to the new words' width, where the new words end (ADE motion, "Separators").
          data-changes={clause.fate === "changes" ? "" : undefined}
          aria-hidden={clause.fate === "leaves" ? true : undefined}
        >
          <Words
            item={{ ...clause.held, comma: false }}
            hideWords={clause.shown === null || phase.unseen.has(clause.key)}
            after={phase.after.get(clause.key)}
          />
        </span>
      ))}
      <span className={styles.measure} aria-hidden="true">
        {phase.next.map((item, at) => (
          <span key={item.key} data-candidate={item.key} className={styles.candidate}>
            <Words
              item={{ ...item, comma: false }}
              after={at < phase.next.length - 1 ? "whole" : undefined}
            />
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * A clause's separator and words, each in the element that fades: at rest the separator before the
 * words, and while places move the one after them.
 */
function Words(props: {
  item: Item;
  hideWords?: boolean;
  hideComma?: boolean;
  after?: After | undefined;
}) {
  const intl = useIntl();
  const comma = intl.formatMessage({ id: "conversation.status.comma" });
  return (
    <>
      {/* motion: Separators */}
      {props.item.comma ? (
        <span
          data-comma=""
          className={styles.comma}
          style={props.hideComma === true ? { opacity: 0 } : undefined}
        >
          {comma}
        </span>
      ) : null}
      <span data-words="" style={props.hideWords === true ? { opacity: 0 } : undefined}>
        <ClauseWords kind={props.item.kind}>{props.item.text}</ClauseWords>
      </span>
      {/* motion: Separators */}
      {props.after === undefined ? null : (
        <span
          data-after=""
          className={styles.comma}
          style={props.after === "hidden" ? { opacity: 0 } : undefined}
        >
          {comma}
        </span>
      )}
    </>
  );
}

/** One clause's words as its kind reads: work sweeps, the owner's turn is amber, the rest quiet. */
export function ClauseWords(props: { kind: SentencePart["kind"]; children: ReactNode }) {
  return props.kind === "work" || props.kind === "retry" ? (
    <SweepingWords>{props.children}</SweepingWords>
  ) : (
    <span className={styles[props.kind]}>{props.children}</span>
  );
}
