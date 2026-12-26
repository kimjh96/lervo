import type { ReactNode } from "react";

import { ChevronRightIcon } from "../icons";
import styles from "./ChoiceCard.module.css";

/** One way to go on from a choice card: its icon, its name, and a line on what it does. */
export interface Choice {
  readonly key: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail: string;
  readonly onChoose: () => void;
}

/**
 * The few ways to start something, as the rows of one card on the window's glass, like a macOS
 * welcome window (Lervo ADE projects, "The first run"): one surface with the input fill, a faint
 * inner edge, and the raised shadow. Each row is a button with its icon, its name over a line on
 * what it does, and an arrow that says it goes on. Space alone parts the rows, so no line appears
 * or vanishes as the pointer moves over them. The pointer fills a row, a press keeps that fill, and
 * the keyboard's ring sits inside the row's corners.
 */
export function ChoiceCard(props: {
  /** The card's accessible name, as the welcome over it. */
  label: string;
  choices: readonly Choice[];
  /** While one of the ways runs: every row dims and takes no press. */
  disabled?: boolean;
  /** Lights the card's edge, as when a folder is held over the window to drop on it. */
  lit?: boolean;
}) {
  return (
    <div
      className={styles.card}
      role="group"
      aria-label={props.label}
      data-lit={props.lit === true ? "" : undefined}
    >
      {props.choices.map((choice) => (
        <button
          key={choice.key}
          type="button"
          className={styles.choice}
          disabled={props.disabled}
          onClick={choice.onChoose}
        >
          <span className={styles.icon}>{choice.icon}</span>
          <span className={styles.text}>
            <span className={styles.title}>{choice.title}</span>
            <span className={styles.detail}>{choice.detail}</span>
          </span>
          <span className={styles.chevron}>
            <ChevronRightIcon size="sm" />
          </span>
        </button>
      ))}
    </div>
  );
}
