import { beforeEach, describe, expect, it } from "vitest";

import type { Workspace } from "../src/features/workspaces/model/types";
import {
  forgetUnclosed,
  noteUnclosed,
  unclosedNotice,
  useUnclosed,
} from "../src/features/workspaces/model/unclosed";

const DONE_AT = "2026-11-24T01:00:00Z";
const conversation = (workspaceId: string, doneAt: string | undefined = DONE_AT) =>
  ({ workspaceId, doneAt }) as Workspace;
const failure = (workspaceId: string, code = "view_unavailable") => ({
  workspaceId,
  doneAt: DONE_AT,
  code,
});
/** The code and the conversations the notice names while `listed` are open. */
const shown = (...listed: Workspace[]) => {
  const notice = unclosedNotice(useUnclosed.getState().failures, listed);
  return notice === null
    ? null
    : [notice.code, ...notice.workspaces.map((workspace) => workspace.workspaceId)];
};

describe("the finished conversations Lervo could not close", () => {
  beforeEach(() => useUnclosed.setState({ failures: [] }));

  it("are named one reason at a time, and the next shows once the first is dismissed", () => {
    noteUnclosed(failure("wsp_a"));
    noteUnclosed(failure("wsp_b", "application_timeout"));
    noteUnclosed(failure("wsp_c"));
    const listed = ["wsp_a", "wsp_b", "wsp_c"].map((id) => conversation(id));
    expect(shown(...listed)).toEqual(["view_unavailable", "wsp_a", "wsp_c"]);
    useUnclosed.getState().dismiss("view_unavailable");
    expect(shown(...listed)).toEqual(["application_timeout", "wsp_b"]);
    useUnclosed.getState().dismiss("application_timeout");
    expect(shown(...listed)).toBeNull();
  });

  it("are not named once gone, or once their work came back", () => {
    noteUnclosed(failure("wsp_a"));
    expect(shown()).toBeNull();
    expect(shown({ workspaceId: "wsp_a" } as Workspace)).toBeNull();
    expect(shown(conversation("wsp_a", "2026-11-24T02:00:00Z"))).toBeNull();
  });

  it("keep only the last failure of each, and none once its close is tried again", () => {
    noteUnclosed(failure("wsp_a"));
    noteUnclosed(failure("wsp_a", "session_stop_timeout"));
    expect(useUnclosed.getState().failures).toEqual([failure("wsp_a", "session_stop_timeout")]);
    forgetUnclosed("wsp_a");
    expect(useUnclosed.getState().failures).toEqual([]);
  });
});
