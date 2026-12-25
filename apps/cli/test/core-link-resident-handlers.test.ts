import type { HostedStreamDecoder } from "@lervo/adapter-contract";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CoreLinkHandlers } from "../src/core-link-handlers.js";
import { residentCoreLinkHandlers } from "../src/core-link-resident-handlers.js";
import { TURN_END_WAIT_MS } from "../src/core-link-wait.js";
import { CoreLinkWork } from "../src/core-link-work.js";
import type { WorkLink } from "../src/work-link.js";

describe("the resident process's handlers", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  // pli_de01bf8e: the serve command's handlers without `report` passed every test (Orin, M9 on
  // #1728), and a late turn end then went to no log.
  it("log a late turn end to the session host's log they are given", async () => {
    const reported: string[] = [];
    const { report } = residentCoreLinkHandlers(
      {} as CoreLinkHandlers,
      new Set(),
      (line) => void reported.push(line),
    );
    // Records that never settle; the notices are kept in memory only, as the late test keeps them.
    const link = {
      placeOf: () => ({ given: [], ahead: 0, aheadBy: {} }),
      output: () => new Promise(() => undefined),
    } as unknown as WorkLink;
    const work = new CoreLinkWork(
      { workLink: () => link, ...(report === undefined ? {} : { report }) },
      () => undefined,
    );
    const decoder = { takeTurnEnds: () => [{ kind: "normal" }] } as unknown as HostedStreamDecoder;
    const due = work.due("s1", decoder, [], null);
    expect(due).not.toBeNull();
    work.answerEnd(due!, () => undefined);
    await vi.advanceTimersByTimeAsync(TURN_END_WAIT_MS);
    expect(reported).toEqual([
      `work_turn_late session=${sha256("s1")} given=none ahead=0 ahead_by=none waited_ms=${TURN_END_WAIT_MS}`,
    ]);
  });
});
