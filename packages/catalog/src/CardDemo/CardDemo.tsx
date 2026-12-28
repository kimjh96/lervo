import { useState } from "react";
import { ArrowUpIcon, IconButton, InputCard, InputField } from "@lervo/ui";

export function CardDemo(props: {
  surface: "input" | "floating";
  /** `stacked` as the start card; `growing` stays one line and grows as its text wraps or breaks. */
  layout: "stacked" | "growing";
  dropHint?: string;
}) {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const stacked = props.layout === "stacked";
  const writing = focused || text !== "";
  return (
    <div style={{ width: "100%", maxWidth: "var(--layout-start-max-width)" }}>
      <InputCard
        surface={props.surface}
        layout={stacked ? "stacked" : "line"}
        onFocusWithin={setFocused}
        dropHint={props.dropHint}
        onSubmit={() => setText("")}
      >
        <InputField
          size={stacked ? "input" : "body"}
          rows={stacked ? 3 : 1}
          maxLines={stacked ? undefined : 8}
          label="Instruction"
          placeholder={
            stacked
              ? "Describe the work, as you would to a colleague"
              : "Reply or give a new instruction"
          }
          value={text}
          onChange={setText}
          onSubmit={() => setText("")}
        />
        {stacked || writing ? (
          <IconButton
            type="submit"
            round
            label="Send"
            icon={<ArrowUpIcon size="lg" />}
            disabled={text.length === 0}
          />
        ) : null}
      </InputCard>
    </div>
  );
}
