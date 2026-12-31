import { useState } from "react";
import { Disclosure, DisclosureCaret, LineButton, Text } from "@lervo/ui";

const BEGINNING = "Move the release notes into the changelog.";
const REST = "Keep every heading, then check that each link still opens the page it names.";

/** A line that opens to its details, or with `folds` a message that shows its beginning closed. */
export function DisclosureDemo(props: { open: boolean; folds?: boolean }) {
  const [open, setOpen] = useState(props.open);
  return (
    <Text as="div" type="meta" tone="secondary">
      <Disclosure
        open={open}
        folds={props.folds}
        line={
          <LineButton
            room="hover"
            width="content"
            expanded={open}
            onClick={() => setOpen((now) => !now)}
          >
            <span style={{ alignSelf: "center" }}>
              <DisclosureCaret />
            </span>
            {props.folds === true ? "Message not confirmed" : "Edit src/login.ts"}
          </LineButton>
        }
      >
        {props.folds === true ? (
          <div style={{ width: "20em" }}>
            {BEGINNING}
            {/* motion: Disclosure: tool activity, details */}
            {open ? <div>{REST}</div> : null}
          </div>
        ) : (
          <div>2 lines changed</div>
        )}
      </Disclosure>
    </Text>
  );
}
