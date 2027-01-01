// The wait of a hook no slot could take (terminal-context-waiting-hooks.ts), on real sockets.
import { connect, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import {
  terminalContextEnvironment,
  type TerminalContextAnswer,
  type TerminalContextRequest,
} from "../src/terminal-context-request.js";
import {
  startTerminalContextServer,
  type TerminalContextLanes,
} from "../src/terminal-context-server.js";

const runtimeHash = `sha256:${"a".repeat(64)}`;
const environment = { HOME: "/home/owner" } as NodeJS.ProcessEnv;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

/** The event each kind of request names. */
const EVENTS: Readonly<Record<TerminalContextRequest["kind"], string>> = {
  prompt: "UserPromptSubmit",
  stop: "Stop",
  tool: "PreToolUse",
  tool_end: "PostToolUse",
  tool_failure: "PostToolUseFailure",
  batch: "PostToolBatch",
};

/** A server whose hooks end when `end` is called with their prompt's name. */
async function serving(input: { lanes?: TerminalContextLanes; now?: () => number } = {}) {
  const directory = await mkdtemp(resolve(tmpdir(), "lvwait-"));
  const socketPath = resolve(directory, "context.s");
  const ends = new Map<string, () => void>();
  const ran: string[] = [];
  const declined = vi.fn();
  const server = startTerminalContextServer({
    onBusyDecline: declined,
    now: input.now ?? Date.now,
    socketPath,
    runtimeHash,
    environment,
    run: (request) =>
      new Promise<TerminalContextAnswer>((done) => {
        ran.push(request.input);
        ends.set(request.input, () => done({ stdout: request.input, stderr: "", exitCode: 0 }));
      }),
    ...(input.lanes === undefined ? {} : { lanes: input.lanes }),
  });
  await server.ready;
  cleanups.push(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const send = (name: string, kind: TerminalContextRequest["kind"] = "prompt") => {
    const text = JSON.stringify({ hook_event_name: EVENTS[kind], prompt: name });
    const socket: Socket = connect(socketPath);
    let received = "";
    const answered = new Promise<string>((done) => socket.on("close", () => done(received)));
    socket.on("error", () => undefined);
    socket.on("connect", () =>
      socket.write(
        `${JSON.stringify({
          version: 1,
          kind,
          runtime: runtimeHash,
          cwd: "/work/repository",
          args: ["--provider", "claude", "--contract", "2"],
          environment: terminalContextEnvironment(environment),
          elapsed: 40,
          input: text,
        } satisfies TerminalContextRequest)}\n`,
      ),
    );
    socket.on("data", (chunk) => {
      received += chunk.toString();
      if (received === "A") socket.write("G");
    });
    return { socket, answered, text };
  };
  const end = (text: string) => ends.get(text)!();
  return { server, send, end, ran, declined };
}

const BUSY = '{"declined":"busy"}\n';
/** Longer than a prompt may wait. */
const outwait = () => new Promise((done) => setTimeout(done, 450));
/** Long enough for a request to be read, and well inside the time a prompt may wait. */
const arrive = () => new Promise((done) => setTimeout(done, 30));

it("serves the prompts that waited once the slot is free, the one that came first before the next", async () => {
  const { send, end, ran } = await serving();
  const first = send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const second = send("second");
  await arrive();
  const third = send("third");
  await arrive();
  expect(ran).toEqual([first.text]);
  end(first.text);
  await vi.waitFor(() => expect(ran).toEqual([first.text, second.text]));
  end(second.text);
  await vi.waitFor(() => expect(ran).toEqual([first.text, second.text, third.text]));
  end(third.text);
  for (const each of [first, second, third])
    expect(JSON.parse((await each.answered).slice(1))).toMatchObject({
      ok: true,
      stdout: each.text,
    });
});

it("declines a prompt as busy once its wait is over, before the launcher gives up", async () => {
  const { send, ran, declined } = await serving();
  send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const startedAt = performance.now();
  expect(await send("second").answered).toBe(BUSY);
  const waited = performance.now() - startedAt;
  expect(waited).toBeGreaterThan(300);
  // The launcher waits 500 ms from its connection to `A`.
  expect(waited).toBeLessThan(500);
  expect(ran).toHaveLength(1);
  expect(declined).toHaveBeenCalledOnce();
});

it.each(["tool", "tool_end", "tool_failure", "batch", "stop"] as const)(
  "keeps a %s hook waiting until the slot is free",
  async (kind) => {
    const { send, end, ran, declined } = await serving();
    const first = send("first");
    await vi.waitFor(() => expect(ran).toHaveLength(1));
    const waited = send("waited", kind);
    await arrive();
    end(first.text);
    await vi.waitFor(() => expect(ran).toEqual([first.text, waited.text]));
    end(waited.text);
    expect(JSON.parse((await waited.answered).slice(1))).toMatchObject({ stdout: waited.text });
    expect(declined).not.toHaveBeenCalled();
  },
);

it("serves a prompt before a tool hook that waited longer", async () => {
  const { send, end, ran } = await serving();
  const first = send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  send("tool", "tool");
  await arrive();
  const prompt = send("prompt");
  await arrive();
  end(first.text);
  await vi.waitFor(() => expect(ran).toEqual([first.text, prompt.text]));
  end(prompt.text);
});

it("declines a tool hook as busy once its wait is over, before the launcher gives up", async () => {
  const { send, ran, declined } = await serving();
  send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const startedAt = performance.now();
  expect(await send("tool", "tool").answered).toBe(BUSY);
  expect(performance.now() - startedAt).toBeLessThan(500);
  expect(declined).toHaveBeenCalledWith("tool", expect.anything(), expect.anything());
});

it("passes over a waiting client that left, and serves the next", async () => {
  const { send, end, ran } = await serving();
  const first = send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const second = send("second");
  await arrive();
  const third = send("third");
  await arrive();
  second.socket.destroy();
  await arrive();
  end(first.text);
  await vi.waitFor(() => expect(ran).toEqual([first.text, third.text]));
  end(third.text);
});

it("counts no busy decline for a client that left while it waited", async () => {
  const { send, ran, declined } = await serving();
  send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const second = send("second");
  await arrive();
  second.socket.destroy();
  await outwait();
  expect(declined).not.toHaveBeenCalled();
});

it("leaves a prompt that got its slot alone, however long its hook then runs", async () => {
  const { send, end, ran, declined } = await serving();
  const first = send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const second = send("second");
  await arrive();
  end(first.text);
  await vi.waitFor(() => expect(ran).toHaveLength(2));
  await outwait();
  end(second.text);
  expect(JSON.parse((await second.answered).slice(1))).toMatchObject({ stdout: second.text });
  expect(declined).not.toHaveBeenCalled();
});

it("declines a prompt whose time passed while the event loop was held, instead of serving it", async () => {
  let ahead = 0;
  const { send, end, ran } = await serving({ now: () => Date.now() + ahead });
  const first = send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const second = send("second");
  await arrive();
  ahead = 10_000;
  end(first.text);
  expect(await second.answered).toBe(BUSY);
  expect(ran).toHaveLength(1);
});

it("hands a waiting prompt to a lane that became free, unread bytes and all, in the order they came", async () => {
  let freed!: () => void;
  let free = false;
  const handed: string[] = [];
  const lanes: TerminalContextLanes = {
    hand: (socket, request, rest) => {
      if (!free) return false;
      free = false;
      handed.push(request.input);
      const unread = (socket.read() as Buffer | null) ?? Buffer.alloc(0);
      socket.end(`lane ${Buffer.concat([rest, unread]).toString()}\n`);
      return true;
    },
    busy: () => true,
    onFree: (listener) => (freed = listener),
    finish: () => Promise.resolve(),
    slots: () => Promise.resolve([]),
  };
  const { send, end, ran } = await serving({ lanes });
  const first = send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const second = send("second");
  await arrive();
  second.socket.write("late");
  const third = send("third");
  await arrive();
  // An announcement that proves wrong moves nobody back in the line.
  freed();
  expect(handed).toEqual([]);
  free = true;
  freed();
  expect(handed).toEqual([second.text]);
  expect(await second.answered).toBe("lane late\n");
  end(first.text);
  await vi.waitFor(() => expect(ran).toEqual([first.text, third.text]));
  end(third.text);
  expect(JSON.parse((await third.answered).slice(1))).toMatchObject({ ok: true });
});

it("closes a waiting prompt when the server finishes, so the launcher takes the cached base", async () => {
  const { server, send, end, ran } = await serving();
  const first = send("first");
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const second = send("second");
  await arrive();
  const finished = server.finish();
  expect(await second.answered).toBe("");
  end(first.text);
  await finished;
  expect(ran).toHaveLength(1);
});
