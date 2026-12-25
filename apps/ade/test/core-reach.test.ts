import type { HostMessage } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { bindCoreReach, retryCore } from "../src/features/connection/model/core";
import { useConnectionStore } from "../src/features/connection/model/store";
import type { ConnectionState } from "../src/ports";

/** A session host the test speaks for. */
function scripted() {
  let say: (message: HostMessage) => void = () => undefined;
  let become: (state: ConnectionState) => void = () => undefined;
  const unbind = bindCoreReach({
    onMessage: (listener) => {
      say = listener;
      return () => undefined;
    },
    onState: (listener) => {
      become = listener;
      return () => undefined;
    },
  });
  const unreachable = (value: boolean, reason?: string) =>
    say({
      kind: "notice",
      code: "core_unreachable",
      parameters: reason === undefined ? { unreachable: value } : { unreachable: value, reason },
    });
  return { unreachable, become: (state: ConnectionState) => become(state), say, unbind };
}

const shown = () => useConnectionStore.getState().coreFailure;

describe("a core the session host could not reach", () => {
  beforeEach(() => useConnectionStore.setState({ coreFailure: null }));

  it("shows until the core is reached, or the connection ends", () => {
    const host = scripted();
    host.unreachable(true);
    expect(shown()).toBe("core_unavailable");
    host.say({ kind: "notice", code: "core_outdated", parameters: { outdated: true } });
    expect(shown()).toBe("core_unavailable");
    host.unreachable(false);
    expect(shown()).toBeNull();
    host.unreachable(true);
    host.become("reconnecting");
    expect(shown()).toBeNull();
  });

  it("shows the code the session host gives for why, and only a code", () => {
    const host = scripted();
    host.unreachable(true, "core_program_not_found");
    expect(shown()).toBe("core_program_not_found");
    host.unreachable(true, "/Users/someone/.local/bin/lervo");
    expect(shown()).toBe("core_unavailable");
    host.unreachable(false, "core_program_not_found");
    expect(shown()).toBeNull();
  });

  it("is tried again with a request any core answers, and a failure stays quiet", async () => {
    const asked: string[] = [];
    retryCore({
      run: (async (command: string) => {
        asked.push(command);
        throw new Error("application_unavailable");
      }) as never,
    });
    await Promise.resolve();
    expect(asked).toEqual(["workspace.list"]);
  });
});
