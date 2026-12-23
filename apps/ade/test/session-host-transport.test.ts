import { beforeEach, describe, expect, it, vi } from "vitest";

import { type ShellMessage, tauriTransport } from "../src/platform/session-host";

const shell = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: shell.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: shell.listen }));

type Take = {
  readonly connection: number;
  readonly received: number;
  readonly answer: (messages: unknown[]) => void;
};

/** The shell: each `host_take` waits in `takes` until the test answers it. */
function fakeShell() {
  const takes: Take[] = [];
  const refusals: ((failure: Error) => void)[] = [];
  let signal: () => void = () => undefined;
  let connections = 0;
  shell.listen.mockImplementation((_event: string, run: () => void) => {
    signal = run;
    return Promise.resolve(() => undefined);
  });
  shell.invoke.mockImplementation(
    (command: string, args?: { connection: number; received: number }) => {
      if (command === "host_connect") return Promise.resolve((connections += 1));
      return new Promise((answer, refuse) => {
        takes.push({ connection: args?.connection ?? 0, received: args?.received ?? -1, answer });
        refusals.push(refuse);
      });
    },
  );
  return { takes, refusals, signal: () => signal() };
}

const flush = () => new Promise((done) => setTimeout(done, 0));
const resync = (sessionId: string): ShellMessage => ({
  kind: "session.resync_required",
  sessionId,
});

describe("the shell's messages reach the page as data it takes (pli_2e6bc861)", () => {
  beforeEach(() => {
    shell.invoke.mockReset();
    shell.listen.mockReset();
  });

  it("takes once it is connected, without a signal, so an early message is not left", async () => {
    const { takes } = fakeShell();
    const received: ShellMessage[] = [];
    await tauriTransport().connect((message) => received.push(message));
    expect(takes.map((take) => take.connection)).toEqual([1]);
    takes[0]?.answer([resync("a"), resync("b")]);
    await flush();
    expect(received).toEqual([resync("a"), resync("b")]);
    expect(takes).toHaveLength(1);
  });

  it("runs one take at a time, and a signal during it leads to one more", async () => {
    const { takes, signal } = fakeShell();
    const received: ShellMessage[] = [];
    await tauriTransport().connect((message) => received.push(message));
    signal();
    signal();
    expect(takes).toHaveLength(1);
    takes[0]?.answer([resync("a")]);
    await flush();
    expect(takes).toHaveLength(2);
    takes[1]?.answer([resync("b")]);
    await flush();
    expect(received).toEqual([resync("a"), resync("b")]);
    expect(takes).toHaveLength(2);
  });

  it("tells the shell how many messages it received, so the shell can let those go", async () => {
    const { takes, signal } = fakeShell();
    const transport = tauriTransport();
    await transport.connect(() => undefined);
    takes[0]?.answer([resync("a"), resync("b")]);
    await flush();
    signal();
    takes[1]?.answer([resync("c")]);
    await flush();
    signal();
    expect(takes.map((take) => take.received)).toEqual([0, 2, 3]);
    await transport.connect(() => undefined);
    expect(takes[3]).toMatchObject({ connection: 2, received: 0 });
  });

  it("listens again on the next connection after listening failed", async () => {
    const { takes, signal } = fakeShell();
    shell.listen.mockImplementationOnce(() => Promise.reject(new Error("no listener")));
    const transport = tauriTransport();
    await expect(transport.connect(() => undefined)).rejects.toThrow("no listener");
    await transport.connect(() => undefined);
    expect(shell.listen).toHaveBeenCalledTimes(2);
    takes[0]?.answer([]);
    await flush();
    signal();
    expect(takes).toHaveLength(2);
  });

  it("ends the connection when a take fails, and the next connection listens on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { takes, refusals, signal } = fakeShell();
    const transport = tauriTransport();
    const received: ShellMessage[] = [];
    await transport.connect((message) => received.push(message));
    refusals[0]?.(new Error("gone"));
    await flush();
    expect(received).toEqual([{ kind: "host.disconnected" }]);
    signal();
    expect(takes).toHaveLength(1);
    await transport.connect((message) => received.push(message));
    expect(shell.listen).toHaveBeenCalledTimes(1);
    expect(takes.map((take) => take.connection)).toEqual([1, 2]);
  });

  it("goes on after a message a listener could not handle, and reports it", async () => {
    const reported = vi.fn();
    vi.stubGlobal("reportError", reported);
    const { takes } = fakeShell();
    const received: ShellMessage[] = [];
    await tauriTransport().connect((message) => {
      if (received.push(message) === 1) throw new Error("listener");
    });
    takes[0]?.answer([resync("a"), resync("b")]);
    await flush();
    vi.unstubAllGlobals();
    expect(received).toHaveLength(2);
    expect(reported).toHaveBeenCalledTimes(1);
  });
});
