// The layout harness's tool line whose output changes while it opens (ADE motion, "Space"; pli_4cf30a18).
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { ToolLine } from "../../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../../src/features/conversation/view/ToolLinesProvider";

/** The conversation each line belongs to; a new one for a new line, so that one starts closed. */
let conversation = {};

/**
 * Shows a command whose output has `lines` lines, by the name `line`; the same name again changes the
 * output of the line already there, as the session host's next words of it do.
 */
export function toolOutput(root: Root, intl: IntlShape, line: string, lines: number): void {
  const text = Array.from({ length: lines }, (_, at) => `line ${String(at)}`);
  if (document.querySelector(`[data-output="${line}"]`) === null) conversation = {};
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ToolLinesProvider key={line} conversation={conversation}>
          <div style={{ width: "320px" }} data-output={line}>
            <ToolLine
              item={{
                kind: "tool_activity",
                itemId: `itm_${line}`,
                createdAtMs: 1,
                state: "complete",
                tool: {
                  name: "Bash",
                  status: "succeeded",
                  calls: 1,
                  detail: {
                    subject: { kind: "command", text: "pnpm test" },
                    preview: { format: "output", lines: text, omittedLines: 0, omittedAt: 0 },
                  },
                },
              }}
            />
          </div>
        </ToolLinesProvider>
      </RawIntlProvider>,
    );
  });
}
