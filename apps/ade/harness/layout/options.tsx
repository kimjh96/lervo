// The layout harness's question choices (Lervo ADE sessions, "Questions"). It lays out the real
// `OptionList` with its "Other" line on an opaque surface, so `scripts/layout-options.mjs` can hold
// the pointer down on the line's mark and in its field, and point at a chosen line, and read the
// lines' fills.
import { OptionList } from "@lervo/ui";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";

/** The line already chosen: the first option, the "Other" line, or none. */
export type Chosen = "option" | "other";

const QUESTION = "layout-question";
const QUESTION_TEXT = "Which way?";
const LEFT = "Left";
const RIGHT = "Right";
const OTHER_CHOICE = "Other";
const OTHER_FIELD = "Your own words";
const OTHER_PLACEHOLDER = "Write your own";
const OTHER_WORDS = "A path between the two";

const ignore = () => undefined;

/** Shows one question's choices, with words already in the "Other" field to select. */
export function options(root: Root, chosen?: Chosen): void {
  flushSync(() => {
    root.render(
      <div
        style={{
          width: "360px",
          padding: "24px 32px",
          marginBlockStart: "30vh",
          background: "var(--color-surface-opaque)",
        }}
      >
        <p id={QUESTION}>{QUESTION_TEXT}</p>
        <OptionList
          multi={false}
          labelledBy={QUESTION}
          options={[
            { key: "left", label: LEFT, checked: chosen === "option" },
            { key: "right", label: RIGHT, checked: false },
          ]}
          other={{
            checked: chosen === "other",
            choiceLabel: OTHER_CHOICE,
            fieldLabel: OTHER_FIELD,
            placeholder: OTHER_PLACEHOLDER,
            value: OTHER_WORDS,
            onPick: ignore,
            onChange: ignore,
            onEnter: ignore,
          }}
          onPick={ignore}
        />
      </div>,
    );
  });
}
