import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FormattedMessage, IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { everyMessage } from "./every-message";

const say = (id: string) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(FormattedMessage, { id }),
    ),
  );

describe("what removing a workspace says when the core refuses", () => {
  it("offers removing with changes, and says when their copy could not be kept", () => {
    expect(say("workspace.retire.failed.workspace_has_changes")).toBe(
      "This workspace has uncommitted changes.",
    );
    expect(say("workspace.retire.withChanges")).toBe("Remove with changes");
    expect(say("workspace.retire.questionWithChanges")).toBe(
      "Remove it with its changes? Lervo keeps them for up to 14 days.",
    );
    expect(say("workspace.retire.failed.workspace_nested_repository")).toBe(
      "A nested repository or submodule here has work Lervo cannot keep. Commit and push it, or remove it, first.",
    );
    expect(say("workspace.retire.failed.workspace_holds_only_copy")).toBe(
      "Lervo could not keep everything here, such as a repository in an ignored folder. Move it out first. (workspace_holds_only_copy)",
    );
    expect(say("start.keptChanges")).toBe("Removed. Lervo keeps its changes for up to 14 days.");
    expect(say("workspace.retire.failed.workspace_changes_not_kept")).toBe(
      "Lervo could not keep a copy of the changes, so it removed nothing.",
    );
  });

  it("says that nothing was removed when the folders could not be read, and what to check", () => {
    expect(say("workspace.retire.failed.worktrees_unreadable")).toBe(
      "Lervo could not read this workspace&#x27;s folders, so it removed nothing. Make sure the project&#x27;s disk is connected and readable, then try again. (worktrees_unreadable)",
    );
  });

  it("says what to do when a change waits for integration or the checkout moved", () => {
    expect(say("workspace.retire.failed.workspace_integration_pending")).toBe(
      "A change from this workspace is waiting to be integrated. Remove it after it integrates.",
    );
    expect(say("workspace.retire.failed.workspace_partly_removed")).toBe(
      "Lervo removed some of this workspace&#x27;s folders and could not remove the rest. Try again. (workspace_partly_removed)",
    );
    expect(say("workspace.retire.failed.workspace_worktree_unresolved")).toBe(
      "This workspace&#x27;s folder was moved or switched to another branch. Remove that folder, then try again.",
    );
  });
});

describe("what removing a workspace says when Lervo is slow or away (pli_fb018db9)", () => {
  it("says the workspace is still here and that Lervo was busy or away, not that removing broke", () => {
    expect(say("workspace.retire.failed.application_timeout")).toBe(
      "Lervo is busy and did not answer in time, so the workspace is still here. Try again in a moment.",
    );
    expect(say("workspace.retire.failed.application_unavailable")).toBe(
      "Lervo could not be reached, so the workspace is still here. Try again once Lervo is back.",
    );
  });
});

describe("what the start screen says after a removal Lervo finished while busy (pli_fb018db9)", () => {
  it("says changes may be kept, and that none were when Restore finds none", () => {
    expect(say("start.keptChanges.maybe")).toBe(
      "Removed while Lervo was busy. If it had uncommitted changes, Lervo keeps them for up to 14 days.",
    );
    expect(say("start.keptChanges.none")).toBe(
      "It had no uncommitted changes, so there is nothing to restore.",
    );
  });
});
