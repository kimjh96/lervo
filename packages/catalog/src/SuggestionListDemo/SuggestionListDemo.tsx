import { useState, useRef } from "react";
import { Button, Mark, SuggestionList } from "@lervo/ui";

/** The mention suggestions as an `@` in the reply card opens them, above the control. */
export function SuggestionListDemo() {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  // The control's own bounds: WebKit does not focus a button a click presses.
  const trigger = useRef<HTMLSpanElement>(null);
  const [active, setActive] = useState(0);
  return (
    <span ref={trigger}>
      <Button
        variant="secondary"
        onClick={() => setAnchor(trigger.current?.getBoundingClientRect() ?? null)}
      >
        Type @
      </Button>
      <SuggestionList
        id="catalog-suggestions"
        label="Agents to mention"
        open={anchor !== null}
        anchor={anchor ?? { left: 0, top: 0 }}
        items={[
          {
            key: "agt_catalog_1",
            text: "Arin",
            detail: "Researcher",
            leading: <Mark id="agt_catalog_1" name="Arin" src={null} size="sm" shape="round" />,
          },
          {
            key: "agt_catalog_2",
            text: "Tarin",
            detail: "Joins when mentioned · CEO",
            leading: <Mark id="agt_catalog_2" name="Tarin" src={null} size="sm" shape="round" />,
          },
        ]}
        active={active}
        onActive={setActive}
        onChoose={() => setAnchor(null)}
      />
    </span>
  );
}
