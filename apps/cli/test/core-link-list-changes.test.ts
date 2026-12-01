import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { watchFiles } from "@lervo/repository-knowledge-runtime";
import { coreLinkProtocolDocument } from "@lervo/session-host-contract";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ListChangeLink } from "../src/core-link-list-change-link.js";
import {
  type ListChange,
  type ListChangeSources,
  watchListChanges,
} from "../src/core-link-list-changes.js";
import { type CoreLinkHandlers, CoreLinkServer } from "../src/core-link-server.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Sources whose watches the test fires by hand, by the first file or tree each one names. */
function handSources(projects: { projectId: string; repositoryRoot: string }[]) {
  const armed = new Map<string, () => void>();
  /** Each project's knowledge answer, which the test changes by hand; reads are counted. */
  const answers = new Map<string, boolean | null>();
  let reads = 0;
  const stopped: string[] = [];
  const sources: ListChangeSources = {
    registry: "/state/repositories.json",
    workspaces: ["/state/hosted-launches.json", "/state/hosted-conversations.json"],
    projects: async () => [...projects],
    agents: async (repositoryRoot) => {
      if (repositoryRoot.endsWith("/broken")) throw new Error("no manifest");
      return { files: [`${repositoryRoot}/agents.json`], trees: [`${repositoryRoot}/roles`] };
    },
    knowledge: (projectId, repositoryRoot) => ({
      files: [`${repositoryRoot}/policy.yaml`, `/state/knowledge/${projectId}/events.sqlite`],
      answer: async () => {
        reads += 1;
        return answers.get(projectId) ?? false;
      },
    }),
    watch: (watched, notify) => {
      const name = watched.files[0] ?? watched.trees[0] ?? "";
      armed.set(name, notify);
      return {
        stop: () => {
          armed.delete(name);
          stopped.push(name);
        },
      };
    },
    debounceMilliseconds: 100,
  };
  return {
    sources,
    armed,
    stopped,
    answers,
    reads: () => reads,
    fire: (name: string) => armed.get(name)?.(),
  };
}

describe("the watch of the interface's lists", () => {
  it("reports a burst of writes to one list once, and each list by its own name", async () => {
    vi.useFakeTimers();
    const hand = handSources([
      { projectId: "prj_app", repositoryRoot: "/work/app" },
      { projectId: "prj_site", repositoryRoot: "/work/site" },
    ]);
    const reported: ListChange[] = [];
    const watch = watchListChanges((change) => reported.push(change), hand.sources);
    cleanups.push(() => watch.stop());
    await watch.ready;

    // A retire rewrites the records through a temporary file: several events, one report.
    for (let write = 0; write < 25; write += 1) hand.fire("/state/hosted-launches.json");
    hand.fire("/work/app/agents.json");
    hand.fire("/work/app/agents.json");
    expect(reported).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(reported).toEqual([{ list: "workspaces" }, { list: "agents", projectId: "prj_app" }]);

    // Writes that keep coming report once per wait, never once per write.
    for (let tick = 0; tick < 10; tick += 1) {
      hand.fire("/work/site/agents.json");
      await vi.advanceTimersByTimeAsync(30);
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(reported.slice(2)).toEqual([
      { list: "agents", projectId: "prj_site" },
      { list: "agents", projectId: "prj_site" },
      { list: "agents", projectId: "prj_site" },
    ]);
  });

  it("reports the repository list only when a project's knowledge answer changes", async () => {
    vi.useFakeTimers();
    const hand = handSources([{ projectId: "prj_app", repositoryRoot: "/work/app" }]);
    const reported: ListChange[] = [];
    const watch = watchListChanges((change) => reported.push(change), hand.sources);
    cleanups.push(() => watch.stop());
    await watch.ready;
    expect(hand.reads()).toBe(1);

    // Reading the store, as listing does, touches its files without changing the answer.
    for (let write = 0; write < 5; write += 1) hand.fire("/work/app/policy.yaml");
    await vi.advanceTimersByTimeAsync(500);
    expect(hand.reads()).toBe(2);
    expect(reported).toEqual([]);

    // A pulled policy moves the knowledge to the store: the burst is read once and reported once.
    hand.answers.set("prj_app", true);
    for (let write = 0; write < 5; write += 1) hand.fire("/work/app/policy.yaml");
    await vi.advanceTimersByTimeAsync(500);
    expect(hand.reads()).toBe(3);
    expect(reported).toEqual([{ list: "workspaces" }]);
  });

  it("follows the registry: a new project is watched, and a removed one no longer is", async () => {
    vi.useFakeTimers();
    const projects = [
      { projectId: "prj_app", repositoryRoot: "/work/app" },
      { projectId: "prj_bad", repositoryRoot: "/work/broken" },
    ];
    const hand = handSources(projects);
    const reported: ListChange[] = [];
    const watch = watchListChanges((change) => reported.push(change), hand.sources);
    cleanups.push(() => watch.stop());
    await watch.ready;
    // A project whose agent sources cannot be found leaves the others watched, and still
    // follows its own knowledge.
    expect([...hand.armed.keys()]).toEqual([
      "/state/repositories.json",
      "/state/hosted-launches.json",
      "/work/app/policy.yaml",
      "/work/app/agents.json",
      "/work/broken/policy.yaml",
    ]);

    projects.splice(0, 2, { projectId: "prj_site", repositoryRoot: "/work/site" });
    hand.fire("/state/repositories.json");
    await vi.advanceTimersByTimeAsync(100);
    expect(reported).toEqual([{ list: "workspaces" }]);
    expect(hand.stopped).toEqual([
      "/work/app/agents.json",
      "/work/app/policy.yaml",
      "/work/broken/policy.yaml",
    ]);
    hand.fire("/work/site/agents.json");
    await vi.advanceTimersByTimeAsync(100);
    expect(reported[1]).toEqual({ list: "agents", projectId: "prj_site" });

    watch.stop();
    expect(hand.armed.size).toBe(0);
    hand.fire("/work/site/agents.json");
    await vi.advanceTimersByTimeAsync(100);
    expect(reported).toHaveLength(2);
  });

  it(
    "sees a record file replaced and an agent registry written on a real filesystem",
    { timeout: 60_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "lervo-list-changes-"));
      cleanups.push(() => rm(directory, { recursive: true, force: true }));
      const state = join(directory, "state");
      const root = join(directory, "app");
      await mkdir(state);
      await mkdir(join(root, "workforce"), { recursive: true });
      const reported: ListChange[] = [];
      const watch = watchListChanges((change) => reported.push(change), {
        registry: join(state, "repositories.json"),
        workspaces: [join(state, "hosted-launches.json")],
        projects: async () => [{ projectId: "prj_app", repositoryRoot: root }],
        // The role directory does not exist yet, as in a project that has only built-in roles.
        agents: async () => ({
          files: [join(root, "workforce", "agents.json")],
          trees: [join(root, ".lervo", "roles")],
        }),
        knowledge: () => ({ files: [], answer: async () => null }),
        watch: (sources, notify) => watchFiles(sources.files, notify, undefined, sources.trees),
        debounceMilliseconds: 20,
      });
      cleanups.push(() => watch.stop());
      await watch.ready;
      // A file watch is a detector, so each stimulus is rewritten until it is seen.
      const seen = async (expected: ListChange, write: () => Promise<void>) => {
        reported.length = 0;
        await vi.waitFor(
          async () => {
            await write();
            expect(reported).toContainEqual(expected);
          },
          { timeout: 15_000, interval: 250 },
        );
      };
      await seen({ list: "workspaces" }, () =>
        writeFile(join(state, "hosted-launches.json"), `${Date.now()}\n`),
      );
      await seen({ list: "agents", projectId: "prj_app" }, () =>
        writeFile(join(root, "workforce", "agents.json"), `${Date.now()}\n`),
      );
      await seen({ list: "agents", projectId: "prj_app" }, async () => {
        await mkdir(join(root, ".lervo", "roles"), { recursive: true });
        await writeFile(join(root, ".lervo", "roles", "reviewer.json"), `${Date.now()}\n`);
      });
      // Another file beside the records, such as the pending sends, is no list's source. Events
      // of the writes above may still arrive, so only the conversations' list is judged.
      await new Promise((resolve) => setTimeout(resolve, 500));
      reported.length = 0;
      await writeFile(join(state, "room-sends.json"), "{}\n");
      // Reading a source is what the interface's reload does; a read that reported a change
      // would make every reload cause the next one.
      await readFile(join(state, "hosted-launches.json"), "utf8");
      await readdir(state);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(reported).not.toContainEqual({ list: "workspaces" });
    },
  );
});

describe("the core link's list watch", () => {
  const document = coreLinkProtocolDocument();
  const ajv = new Ajv2020({ strict: true });
  ajv.addSchema(document);
  const validResponse = ajv.getSchema(`${String(document.$id)}#/$defs/CoreLinkResponse`)!;

  /** A link whose input stays open until `close`, with what it wrote. */
  function link(handlers: Partial<CoreLinkHandlers>) {
    const written: Record<string, unknown>[] = [];
    // A line sent before the server reads its input waits here, since the server reads what an
    // earlier process left before its first request.
    const queue: (string | null)[] = [];
    let waiting: ((line: string | null) => void) | null = null;
    const send = (line: string | null) => {
      if (waiting === null) queue.push(line);
      else {
        waiting(line);
        waiting = null;
      }
    };
    async function* input() {
      for (;;) {
        const line =
          queue.length > 0
            ? (queue.shift() as string | null)
            : await new Promise<string | null>((resolve) => {
                waiting = resolve;
              });
        if (line === null) return;
        yield `${line}\n`;
      }
    }
    const server = new CoreLinkServer(handlers as CoreLinkHandlers, (line) => {
      const message = JSON.parse(line) as Record<string, unknown>;
      expect(validResponse(message), line).toBe(true);
      written.push(message);
    });
    const ended = server.serve(input());
    return {
      written,
      ended,
      ask: (request: object) => send(JSON.stringify(request)),
      close: () => send(null),
    };
  }

  it("answers changes.watch once the watch is armed, then writes each change", async () => {
    let report: (change: ListChange) => void = () => undefined;
    let arm: () => void = () => undefined;
    const stop = vi.fn();
    const start = vi.fn((sink: (change: ListChange) => void) => {
      report = sink;
      return { ready: new Promise<void>((resolve) => (arm = resolve)), stop };
    });
    const core = link({ watchListChanges: start });
    core.ask({ kind: "changes.watch", id: 1 });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(core.written).toEqual([]);
    arm();
    await vi.waitFor(() =>
      expect(core.written).toEqual([{ kind: "core.result", id: 1, result: {} }]),
    );

    report({ list: "workspaces" });
    report({ list: "agents", projectId: "prj_app" });
    expect(core.written.slice(1)).toEqual([
      { kind: "core.changed", list: "workspaces" },
      { kind: "core.changed", list: "agents", projectId: "prj_app" },
    ]);

    // A second ask, as after the session host forgot it asked, starts no second watch.
    core.ask({ kind: "changes.watch", id: 2 });
    await vi.waitFor(() => expect(core.written).toHaveLength(4));
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    core.close();
    expect(await core.ended).toBe("input_closed");
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("fails changes.watch alone for a core that watches nothing", async () => {
    const core = link({});
    core.ask({ kind: "changes.watch", id: 7 });
    await vi.waitFor(() =>
      expect(core.written).toEqual([{ kind: "core.failed", id: 7, code: "command_unsupported" }]),
    );
    core.close();
    expect(await core.ended).toBe("input_closed");
  });

  it("writes nothing after the link stopped its watch", async () => {
    const written: string[] = [];
    let report: (change: ListChange) => void = () => undefined;
    const changes = new ListChangeLink(
      (sink) => {
        report = sink;
        return { ready: Promise.resolve(), stop: () => (report = () => undefined) };
      },
      (line) => written.push(line),
    );
    await changes.watching();
    report({ list: "workspaces" });
    changes.stop();
    report({ list: "workspaces" });
    expect(written).toEqual(['{"kind":"core.changed","list":"workspaces"}']);
  });
});
