// The question card's focus and readiness (Lervo ADE sessions, "Questions"): where the focus goes
// when the owner asks to see a question or what holds it leaves, and when an arriving question's
// action may act.
import { type RefObject, useEffect, useRef, useState } from "react";

import { enteringMs, leavingMs } from "../../../ui/reduced-motion";
import { useQuestions } from "./questions-context";

/**
 * Moves the focus each time the owner asks to see a question: to its options, or to its tab. Only
 * an ask made while the card shows moves it, so a card that arrives never takes the focus from the
 * reply card's field; and it lands on what arrives, never on the agent's questions that fade out,
 * which take no focus (Orin, pli_18e385d1).
 */
export function useAskedFocus(card: RefObject<HTMLElement | null>): void {
  const { focus } = useQuestions();
  const handled = useRef(focus.seq);
  useEffect(() => {
    if (focus.seq === handled.current) return;
    handled.current = focus.seq;
    const selector =
      focus.to === "tab" ? '[role="tab"][aria-selected="true"]' : '[data-option][tabindex="0"]';
    const target = [...(card.current?.querySelectorAll<HTMLElement>(selector) ?? [])].find(
      (element) => element.closest("[data-leaving]") === null,
    );
    target?.focus();
  }, [card, focus]);
}

/**
 * Keeps the focus in the card when what holds it leaves with the shown question, such as "Back" at
 * the first question or the own-words field: once the step changes, the arriving question's options
 * take it. A step change nobody asked this for moves no focus. Returns the ask.
 */
export function useStepFocus(card: RefObject<HTMLElement | null>, step: number): () => void {
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current) return;
    asked.current = false;
    const target = [
      ...(card.current?.querySelectorAll<HTMLElement>('[data-option][tabindex="0"]') ?? []),
    ].find((element) => element.closest("[data-leaving]") === null);
    target?.focus();
  }, [card, step]);
  return () => {
    asked.current = true;
  };
}

/**
 * Whether the question `key` names has fully arrived, so its action can act: a question that
 * arrives in place of another takes the old one's half leave and its own enter to show. Until
 * then a press could act on what the owner has not read yet.
 */
export function useArmed(key: string): boolean {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(key), leavingMs() / 2 + enteringMs());
    return () => clearTimeout(timer);
  }, [key]);
  return armed === key;
}
