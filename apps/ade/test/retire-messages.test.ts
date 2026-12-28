import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FormattedMessage, IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { everyMessage } from "./every-message";

const say = (id: string, values: Record<string, string> = {}) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(FormattedMessage, { id, values }),
    ),
  );

/** What the popover of a removal refused with `code` says. */
const refused = (code: string) => say(`workspace.retire.failed.${code}`, { code });

describe("what removing a workspace says when the core refuses", () => {
  it("offers removing with changes, and says when their copy could not be kept", () => {
    expect(refused("workspace_has_changes")).toBe(
      "workspace_has_changes: This workspace has uncommitted changes.",
    );
    expect(say("workspace.retire.withChanges")).toBe("Remove with changes");
    expect(say("workspace.retire.questionWithChanges")).toBe(
      "Remove it with its changes? Lervo keeps them for up to 14 days.",
    );
    expect(refused("workspace_nested_repository")).toBe(
      "workspace_nested_repository: A nested repository or submodule here has work Lervo cannot keep. Commit and push it, or remove it, first.",
    );
    expect(refused("workspace_holds_only_copy")).toBe(
      "workspace_holds_only_copy: Lervo could not keep everything here, such as a repository in an ignored folder. Move it out first.",
    );
    expect(say("start.keptChanges")).toBe("Removed. Lervo keeps its changes for up to 14 days.");
    expect(refused("workspace_changes_not_kept")).toBe(
      "workspace_changes_not_kept: Lervo could not keep a copy of the changes, so it removed nothing.",
    );
  });

  it("says that nothing was removed when the folders could not be read, and what to check", () => {
    expect(refused("worktrees_unreadable")).toBe(
      "worktrees_unreadable: Lervo could not read this workspace&#x27;s folders, so it removed nothing. Make sure the project&#x27;s disk is connected and readable, then try again.",
    );
  });

  it("says what to do when a change waits for integration or the checkout moved", () => {
    expect(refused("workspace_integration_pending")).toBe(
      "workspace_integration_pending: A change from this workspace is waiting to be integrated. Remove it after it integrates.",
    );
    expect(refused("workspace_partly_removed")).toBe(
      "workspace_partly_removed: Lervo removed some of this workspace&#x27;s folders and could not remove the rest. Try again.",
    );
    expect(refused("workspace_worktree_unresolved")).toBe(
      "workspace_worktree_unresolved: This workspace&#x27;s folder was moved or switched to another branch. Remove that folder, then try again.",
    );
  });
});

describe("what removing a workspace says when Lervo is slow or away (pli_fb018db9)", () => {
  it("says the workspace is still here and that Lervo was busy or away, not that removing broke", () => {
    expect(refused("application_timeout")).toBe(
      "application_timeout: Lervo is busy and did not answer in time, so the workspace is still here. Try again in a moment.",
    );
    expect(refused("application_unavailable")).toBe(
      "application_unavailable: Lervo could not be reached, so the workspace is still here. Try again once Lervo is back.",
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
