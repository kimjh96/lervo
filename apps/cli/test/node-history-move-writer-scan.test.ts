import { chmod, lutimes, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  scanStaleEventWriters,
  staleWriterRefusal,
  type StaleEventWriterScanPorts,
} from "../src/node-history-move-writer-scan.js";
import { classifyEventWriters, parseProcessTable } from "../src/node-history-move-writers.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A CLI install of `version` whose bundle does or does not name the marker. */
async function install(parent: string, version: string, marker: boolean): Promise<string> {
  const dist = resolve(
    parent,
    `Application Support/Lervo/runtimes/cli/installs/${version}-c77d764ba144/node_modules/@lervo/cli/dist`,
  );
  await mkdir(dist, { recursive: true });
  await writeFile(resolve(dist, "bin.js"), 'import "./repository-runtime.js";\n');
  await writeFile(
    resolve(dist, "repository-runtime.js"),
    marker ? 'const MARKER = "store-move.json";\n' : "const EVENTS = 1;\n",
  );
  return resolve(dist, "bin.js");
}

async function host() {
  const parent = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-writer-scan-")));
  roots.push(parent);
  const source = resolve(parent, "orca/argo");
  const target = resolve(parent, "Lervo/argo");
  const elsewhere = resolve(parent, "other");
  for (const root of [source, target, elsewhere]) await mkdir(root, { recursive: true });
  const old = await install(parent, "0.73.0", false);
  const current = await install(parent, "0.75.0", true);
  const config = resolve(parent, "Application Support/Lervo/nodes/prj_argo/config.json");
  await mkdir(resolve(config, ".."), { recursive: true });
  await writeFile(config, JSON.stringify({ repositoryRoot: source }));
  // Processes start after the fixture's files exist, to the second, as `ps` reports them.
  startedAt = Math.floor(Date.now() / 1_000) * 1_000;
  return { parent, source, target, elsewhere, old, current, config };
}

let startedAt = 0;
const proc = (pid: number, args: string, ppid = 1, started = startedAt) => ({
  pid,
  ppid,
  startedAt: started,
  args,
});

function ports(
  processes: ReturnType<typeof proc>[],
  cwds: Record<number, string>,
  pointers: { hook?: string | null; cli?: string | null } = {},
): Partial<StaleEventWriterScanPorts> {
  return {
    listProcesses: async () => processes,
    processCwd: async (pid) => cwds[pid] ?? null,
    hookRuntimeEntry: async () => pointers.hook ?? null,
    cliOnPath: async () => pointers.cli ?? null,
  };
}

describe("reading the host's process table (ADR-0680)", () => {
  it("parses ps lines whose paths contain spaces and classifies each Lervo process", () => {
    const table = parseProcessTable(
      [
        "  101     1 Sun Nov 29 19:33:26 2026     node /Users/me/.local/bin/lervo application serve --stdio",
        "  102     1 Sun Nov 29 20:35:40 2026     /n/node /Users/me/Library/Application Support/Lervo/runtimes/node/7b56/node-runtime.js --config /Users/me/Library/Application Support/Lervo/nodes/p/config.json",
        "  103   102 Sun Nov 29 20:35:41 2026     /n/node /Users/me/Library/Application Support/Lervo/runtimes/node/7b56/node-runtime.js knowledge-worker --root /Users/me/orca/argo --provider claude --owner 102",
        "  104     1 Sun Nov 29 20:47:45 2026     /n/node /Users/me/.lervo/terminal-hooks/94b7/runtime-v2.mjs context-server",
        "  105     1 Sun Nov 29 20:47:45 2026     /usr/bin/ssh -W [localhost]:2222 lervo",
        "  106     1 Sun Nov 29 20:47:45 2026     node /repo/.lervo/generated/terminal-hooks/runtime-v2.mjs --provider claude",
        "garbage",
      ].join("\n"),
    );
    expect(table.map((process) => process.pid)).toEqual([101, 102, 103, 104, 105, 106]);
    const writers = classifyEventWriters(table);
    expect(writers.map((writer) => [writer.process.pid, writer.kind])).toEqual([
      [101, "application_serve"],
      [102, "node"],
      [103, "node_knowledge_worker"],
      [104, "terminal_context_server"],
    ]);
    expect(writers[1]!.scope).toEqual({
      kind: "config",
      candidates: ["/Users/me/Library/Application Support/Lervo/nodes/p/config.json"],
    });
    expect(writers[2]!.scope).toEqual({ kind: "root", candidates: ["/Users/me/orca/argo"] });
    expect(writers[1]!.entries).toContain(
      "/Users/me/Library/Application Support/Lervo/runtimes/node/7b56/node-runtime.js",
    );
  });
});

describe("scanning for writers that ignore the history-move marker (ADR-0680)", () => {
  it("reports old writers of either root and every host-wide one, and passes current code", async () => {
    const h = await host();
    const scan = await scanStaleEventWriters({
      roots: [h.source, h.target],
      ports: ports(
        [
          proc(201, `node ${h.old} application serve --stdio`),
          proc(202, `node ${h.old} workstream current`),
          proc(203, `node ${h.old} workstream current`),
          proc(204, `node ${h.current} workstream current`),
          proc(205, `node ${h.old} knowledge worker --watch --host --config /x.json`),
        ],
        { 202: h.target, 203: h.elsewhere, 204: h.source },
      ),
    });
    expect(scan).toEqual({
      status: "read",
      stale: [
        { pid: 201, kind: "application_serve", cliVersion: "0.73.0", markerSupport: "missing" },
        { pid: 202, kind: "cli", cliVersion: "0.73.0", markerSupport: "missing" },
        { pid: 205, kind: "knowledge_host", cliVersion: "0.73.0", markerSupport: "missing" },
      ],
    });
    expect(JSON.stringify(scan)).not.toContain(h.parent);
  });

  it("passes when every writer runs code with the marker", async () => {
    const h = await host();
    expect(
      await scanStaleEventWriters({
        roots: [h.source, h.target],
        ports: ports(
          [proc(301, `node ${h.current} application serve --stdio`)],
          {},
          {
            cli: h.current,
            hook: h.current,
          },
        ),
      }),
    ).toEqual({ status: "read", stale: [] });
  });

  it("reads when a writer started the same in every zone the host may have", async () => {
    const h = await host();
    const bin = resolve(h.parent, "bin");
    await mkdir(bin);
    // `ps` prints a start in the zone it is asked in: here 11 hours behind unless asked in UTC.
    const printed = (time: number) =>
      new Date(time)
        .toUTCString()
        .replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/u, "$1 $3 $2 $5 $4");
    await writeFile(
      resolve(bin, "ps"),
      `#!/bin/sh\nif [ "$TZ" = UTC ]; then at="${printed(startedAt)}"; else at="${printed(startedAt - 11 * 3_600_000)}"; fi\necho "  701     1 $at     node ${h.old} application serve --stdio"\n`,
    );
    await chmod(resolve(bin, "ps"), 0o700);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
    vi.stubEnv("TZ", "Pacific/Pago_Pago");
    const { listProcesses: _real, ...others } = ports([], {});
    // Read 11 hours early, the writer's code would look rewritten since it started: `unknown`.
    expect(await scanStaleEventWriters({ roots: [h.source, h.target], ports: others })).toEqual({
      status: "read",
      stale: [
        { pid: 701, kind: "application_serve", cliVersion: "0.73.0", markerSupport: "missing" },
      ],
    });
  });

  it("leaves out the moved Node and what it started, but not another Node of the root", async () => {
    const h = await host();
    const runtime = resolve(h.parent, "runtimes/node/7b56/node-runtime.js");
    await mkdir(resolve(runtime, ".."), { recursive: true });
    await writeFile(runtime, "const NODE = 1;\n");
    const other = resolve(h.parent, "other-config.json");
    await writeFile(other, JSON.stringify({ repositoryRoot: h.target }));
    const scan = await scanStaleEventWriters({
      roots: [h.source, h.target],
      exclude: { nodeConfigPath: h.config },
      ports: ports(
        [
          proc(401, `/n/node ${runtime} --config ${h.config}`),
          proc(402, `/n/node ${runtime} knowledge-worker --root ${h.source} --owner 401`, 401),
          proc(403, `/n/node ${runtime} --config ${other}`),
        ],
        {},
      ),
    });
    expect(scan).toMatchObject({ status: "read", stale: [{ pid: 403, kind: "node" }] });
  });

  it("counts a writer whose code cannot be known: a link changed after it started, or no cwd", async () => {
    const h = await host();
    const link = resolve(h.parent, "bin/lervo");
    await mkdir(resolve(link, ".."), { recursive: true });
    await symlink(h.current, link);
    const later = new Date(startedAt + 60_000);
    await lutimes(link, later, later);
    const settled = resolve(h.parent, "bin2/lervo");
    await mkdir(resolve(settled, ".."), { recursive: true });
    await symlink(h.current, settled);
    // `ps` start times have one-second resolution, so a link set in the start second is the code loaded.
    const sameSecond = new Date(startedAt + 400);
    await lutimes(settled, sameSecond, sameSecond);
    const scan = await scanStaleEventWriters({
      roots: [h.source, h.target],
      ports: ports(
        [
          proc(503, `node ${settled} application serve --stdio`),
          proc(501, `node ${link} application serve --stdio`),
          proc(502, `node ${h.old} workstream current`),
        ],
        {},
      ),
    });
    expect(scan).toMatchObject({
      status: "read",
      stale: [
        { pid: 501, kind: "application_serve", markerSupport: "unknown" },
        { pid: 502, kind: "cli", markerSupport: "missing" },
      ],
    });
  });

  it("counts a bundle rebuilt in place after the process started as unknown", async () => {
    const h = await host();
    // The process started from this bundle, which a later build rewrote in the same directory.
    await writeFile(
      resolve(h.current, "../repository-runtime.js"),
      'const MARKER = "store-move.json";\n',
    );
    const scan = await scanStaleEventWriters({
      roots: [h.source, h.target],
      ports: ports(
        [proc(601, `node ${h.current} application serve --stdio`, 1, startedAt - 3_000)],
        {},
      ),
    });
    expect(scan).toEqual({
      status: "read",
      stale: [
        { pid: 601, kind: "application_serve", cliVersion: "0.75.0", markerSupport: "unknown" },
      ],
    });
    expect(staleWriterRefusal(scan)?.code).toBe("node_history_move_stale_writer_running");
  });

  it("reports the host's hook runtime and the lervo on PATH when they predate the marker", async () => {
    const h = await host();
    const scan = await scanStaleEventWriters({
      roots: [h.source, h.target],
      ports: ports([], {}, { hook: h.old, cli: h.old }),
    });
    expect(scan).toEqual({
      status: "read",
      stale: [
        {
          pid: null,
          kind: "terminal_hook_runtime",
          cliVersion: "0.73.0",
          markerSupport: "missing",
        },
        { pid: null, kind: "cli_on_path", cliVersion: "0.73.0", markerSupport: "missing" },
      ],
    });
  });

  it("is unreadable when the process table cannot be read, which refuses the move", async () => {
    const scan = await scanStaleEventWriters({
      roots: ["/a", "/b"],
      ports: {
        listProcesses: async () => {
          throw new Error("ps failed");
        },
      },
    });
    expect(scan).toEqual({ status: "unreadable" });
    expect(staleWriterRefusal(scan)?.code).toBe("node_history_move_writers_unreadable");
    expect(staleWriterRefusal({ status: "read", stale: [] })).toBeNull();
  });
});
