import type { HostMessage } from "@lervo/session-host-contract";
import { expect, it, vi } from "vitest";

import { HeldHost } from "../src/features/conversation/model/held-host";
import type { SessionHost } from "../src/ports";

/** A session host whose messages and answers a test gives. */
function scripted() {
  const listeners = new Set<(message: HostMessage) => void>();
  const host = {
    connection: "connected",
    request: vi.fn(async () => said("answer")),
    post: vi.fn(async () => "req_1"),
    send: vi.fn(async () => undefined),
    onMessage: (listener: (message: HostMessage) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onState: () => () => undefined,
  } as unknown as SessionHost;
  return {
    host,
    say: (name: string) => {
      for (const listener of listeners) listener(said(name));
    },
  };
}

const said = (code: string) => ({ kind: "notice", code, parameters: {} }) as unknown as HostMessage;
const nameOf = (message: HostMessage) => ("code" in message ? message.code : "");

/** A held host, and what a listener and a request of it heard, in order. */
function listening() {
  const { host, say } = scripted();
  const held = new HeldHost(host);
  const heard: string[] = [];
  const stop = held.onMessage((message) => heard.push(nameOf(message)));
  const ask = () => held.request({} as never).then((answer) => void heard.push(nameOf(answer)));
  return { host, held, heard, say, stop, ask };
}

it("passes a message on at once while nothing is held", () => {
  const { heard, say } = listening();
  say("row");
  expect(heard).toEqual(["row"]);
});

it("passes what came while it held on in order, all at once, and holds no more", () => {
  const { held, heard, say } = listening();
  held.hold();
  say("row");
  say("words");
  expect(heard).toEqual([]);
  held.release();
  expect(heard).toEqual(["row", "words"]);
  say("later");
  expect(heard).toEqual(["row", "words", "later"]);
});

it("passes what comes while the held messages go on after them", () => {
  const { held, heard, say } = listening();
  const stop = held.onMessage((message) => {
    if (nameOf(message) === "row") say("told meanwhile");
  });
  held.hold();
  say("row");
  say("words");
  held.release();
  expect(heard).toEqual(["row", "words", "told meanwhile"]);
  stop();
});

// A page read past a message that waits would take that message twice.
it("gives an answer after the messages that came before it", async () => {
  const { held, heard, say, ask } = listening();
  held.hold();
  say("row");
  const asked = ask();
  await new Promise((resolve) => setTimeout(resolve));
  expect(heard).toEqual([]);
  held.release();
  await asked;
  expect(heard).toEqual(["row", "answer"]);
});

// Whoever asked reads the answer in a microtask, so a row passed on at once overtook it and was lost.
it.each(["held with it", "said as the hold ends"])(
  "passes on a row %s only once the answer before it was read",
  async (when) => {
    const { held, heard, say, ask } = listening();
    held.hold();
    const asked = ask();
    await new Promise((resolve) => setTimeout(resolve));
    if (when === "held with it") say("row");
    held.release();
    if (when !== "held with it") say("row");
    expect(heard).toEqual([]);
    await asked;
    await vi.waitFor(() => expect(heard).toEqual(["answer", "row"]));
  },
);

// What stayed in line kept all that came later in line behind it, and the conversation heard no more.
it("goes on with the rest when a listener throws, and reports what it threw", () => {
  const reported = vi.fn();
  vi.stubGlobal("reportError", reported);
  const { host, say } = scripted();
  const held = new HeldHost(host);
  const heard: string[] = [];
  const failure = new Error("bad");
  held.onMessage((message) => {
    if (nameOf(message) === "bad") throw failure;
    heard.push(nameOf(message));
  });
  held.hold();
  for (const name of ["a", "bad", "b"]) say(name);
  held.release();
  say("c");
  expect(heard).toEqual(["a", "b", "c"]);
  expect(reported).toHaveBeenCalledExactlyOnceWith(failure);
  vi.unstubAllGlobals();
});

it("sends what the conversation asks at once, held or not", async () => {
  const { host, held } = listening();
  held.hold();
  await held.post({} as never);
  await held.send({} as never);
  expect(host.post).toHaveBeenCalledOnce();
  expect(host.send).toHaveBeenCalledOnce();
});

it("tells a listener that stopped nothing of what was held", () => {
  const { held, heard, say, stop } = listening();
  held.hold();
  say("row");
  stop();
  held.release();
  expect(heard).toEqual([]);
});

// Text that came just before the hold goes in a frame later, when the conversation already fades in.
it("runs what waits for the next frame after the hold, when it began meanwhile", () => {
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  const { held } = listening();
  const run = vi.fn();
  held.nextFrame(run);
  held.hold();
  for (const frame of frames) frame();
  expect(run).not.toHaveBeenCalled();
  held.release();
  expect(run).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});
