import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  holdConversationStore,
  useConversationStore,
} from "../src/features/conversation/model/store";
import { ARRIVAL_MS } from "../src/features/workspaces/model/arrivals";

const arrived = () => [...useConversationStore.getState().arrived];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a hold of the conversation store", () => {
  it("forgets the rows that arrived once they have entered", () => {
    const hold = holdConversationStore();
    hold.set({ arrived: new Set(["itm_1", "itm_2"]) });
    hold.forget(["itm_1"]);
    vi.advanceTimersByTime(ARRIVAL_MS - 1);
    expect(arrived()).toEqual(["itm_1", "itm_2"]);
    vi.advanceTimersByTime(1);
    expect(arrived()).toEqual(["itm_2"]);
  });

  it("leaves the arrivals of the conversation that took the store since", () => {
    const first = holdConversationStore();
    first.forget(["itm_1"]);
    holdConversationStore().set({ arrived: new Set(["itm_1"]) });
    vi.advanceTimersByTime(ARRIVAL_MS);
    expect(arrived()).toEqual(["itm_1"]);
  });
});
