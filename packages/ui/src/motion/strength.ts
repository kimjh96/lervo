import { type RefObject, useLayoutEffect, useRef } from "react";

import { changeStrength, type Strength } from "./strength-change";

/** What a status mark says: work runs, something waits on the person, or only work left behind runs. */
export type StatusTone = "working" | "attention" | "background";

const STRENGTHS: Readonly<Record<StatusTone, Strength>> = {
  working: "breathing",
  attention: "whole",
  background: "faint",
};

/**
 * Gives a mark the strength its status has, or none without one, and moves a change from the strength on screen to the new one over
 * `duration`. The breath is an opacity loop of the mark's stylesheet, which the compositor runs. It
 * is taken off as the mark changes, and WebKit then sets the new strength in one frame, so the
 * change fades from the value read before. A breath's delay is this change, so it starts from
 * whole. The caller must not render the attribute itself, or the breath ends before it is read.
 */
export function useStrength<Mark extends HTMLElement>(
  tone: StatusTone | null,
  duration: number,
  /** The pseudo-element that draws the mark, when the element itself holds what it marks. */
  pseudoElement?: string,
): RefObject<Mark | null> {
  const strength = tone === null ? "none" : STRENGTHS[tone];
  const mark = useRef<Mark>(null);
  const fade = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    if (mark.current === null) return;
    fade.current = changeStrength(
      { element: mark.current, pseudoElement },
      strength,
      duration,
      fade.current,
    );
  }, [strength, duration, pseudoElement]);
  return mark;
}
