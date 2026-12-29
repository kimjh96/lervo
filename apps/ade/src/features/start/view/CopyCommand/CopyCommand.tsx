import { type ReactNode, useState } from "react";
import { FormattedMessage } from "react-intl";
import { Button, Presence } from "@lervo/ui";

import { failureCode, useClipboard } from "../../../../ports";

/** Copies a command for the terminal and says so in its place, or why it could not beside it. */
export function CopyCommand(props: { command: string; children: ReactNode }) {
  const clipboard = useClipboard();
  const [copied, setCopied] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const copy = () =>
    void clipboard.copy(props.command).then(
      () => {
        setFailure(null);
        setCopied(true);
      },
      (reason: unknown) => setFailure(failureCode(reason)),
    );
  return (
    <>
      <Presence as="span" dwell={false}>
        {/* motion: Coming and going */}
        {failure === null ? null : (
          <FormattedMessage id="start.addedHooks.copyFailed" values={{ code: failure }} />
        )}
      </Presence>
      <Button variant="quiet" onClick={copy}>
        {/* motion: Changing in place */}
        <Presence dwell={false} as="span" contentKey={copied ? "copied" : "copy"}>
          {copied ? <FormattedMessage id="start.addedHooks.copied" /> : props.children}
        </Presence>
      </Button>
    </>
  );
}
