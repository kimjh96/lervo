// The failure over the conversation's top, as the pane places it: an open that failed, which a
// driver brings and takes away. The pane itself needs the session host's ports, which this page has
// not, so the page draws the pane's own failure.
import { flushSync } from "react-dom";
import { create } from "zustand";

import type { OpenFailed } from "../../../src/features/conversation/model/open-failure";
import { useConversationStore } from "../../../src/features/conversation/model/store";
import { PaneFailure } from "../../../src/features/conversation/view/PaneFailure";

const useOpen = create<{ error: OpenFailed | null }>(() => ({ error: null }));

/** The place over the conversation's top, with the failure while the open has failed. */
export function OpenFailurePlace() {
  const error = useOpen((open) => open.error);
  return <PaneFailure error={error} />;
}

const FAILED: OpenFailed = { code: "request_timeout", process: null, step: "reconnect" };

/** Fails the open of a conversation changed to, in the app's own pane, before any row is read. */
export function failChange(): void {
  flushSync(() => useConversationStore.setState({ error: FAILED }));
}

/** Fails the open of the conversation shown, or, with false, has it work again. */
export function failOpen(failed: boolean): void {
  flushSync(() =>
    useOpen.setState({
      error: failed ? FAILED : null,
    }),
  );
}
