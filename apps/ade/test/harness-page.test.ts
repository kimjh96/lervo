// The check pages' server names only the requests it is still answering, so a load that times out
// reports what it waits for and never a request that already ended.
import { Agent, request, type IncomingMessage } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error The harness page helpers are a plain build script without type declarations.
import { openServed, reloadServed, serve } from "../scripts/harness-page.mjs";
import shell from "../src-tauri/tauri.conf.json";

type Link = { requests: number; closed: number | undefined; how: string | undefined };
type Site = {
  url: string;
  pending: () => { path: string; state: string }[];
  connections: (since: number) => Link[];
  close: () => void;
  isolated: boolean;
};

// Larger than a loopback socket's buffers, so a reader that stops reading holds the answer open.
const BIG = 64 * 1024 * 1024;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function site(clock?: () => number, isolated = false, guarded = false): Promise<Site> {
  const directory = await mkdtemp(join(tmpdir(), "harness-page-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "index.html"), "<p>ready</p>");
  await writeFile(join(directory, "big.bin"), Buffer.alloc(BIG));
  const served = (await serve(directory, { clock, isolated, guarded })) as Site;
  cleanups.push(() => served.close());
  return served;
}

/** Asks for `path` and resolves once the answer's head arrives, before any of its body is read. */
function ask(served: Site, path: string, agent?: Agent) {
  return new Promise<{ response: IncomingMessage; cut: () => void }>((done, fail) => {
    const asked = request(new URL(path, served.url), { agent }, (response) => {
      response.pause();
      done({ response, cut: () => asked.destroy() });
    });
    asked.on("error", fail);
    asked.end();
  });
}

describe("serve", () => {
  it("forgets a request cut off midway and one answered in full", async () => {
    const served = await site();
    const big = await ask(served, "big.bin");
    const whole = await ask(served, "index.html");
    whole.response.resume();
    await new Promise((done) => whole.response.on("end", done));
    big.cut();

    await expect.poll(() => served.pending(), { timeout: 5000 }).toEqual([]);
  });

  it("keeps naming a request it is still answering", async () => {
    const served = await site();
    const big = await ask(served, "big.bin");
    cleanups.push(() => big.cut());

    // The reader never reads, so the answer stays unfinished however long this waits.
    await new Promise((done) => setTimeout(done, 200));
    expect(served.pending()).toEqual([
      expect.objectContaining({ path: "/big.bin", state: "sending" }),
    ]);
  });
});

/** Reads `path` in full over `agent`'s kept connection. */
async function read(served: Site, path: string, agent: Agent) {
  const { response } = await ask(served, path, agent);
  response.resume();
  await new Promise((done) => response.on("end", done));
}

describe("serve's isolation", () => {
  const isolationOf = async (served: Site) => {
    const { response } = await ask(served, "index.html");
    response.resume();
    return [
      response.headers["cross-origin-opener-policy"],
      response.headers["cross-origin-embedder-policy"],
    ];
  };

  it("answers a check page without isolating it, so WebKit opens it in the same process", async () => {
    expect(await isolationOf(await site())).toEqual([undefined, undefined]);
  });

  it("isolates a measurement page, which reads the clock finer than 1 ms", async () => {
    expect(await isolationOf(await site(undefined, true))).toEqual(["same-origin", "require-corp"]);
  });
});

describe("serve's guard", () => {
  const policyOf = async (served: Site) => {
    const { response } = await ask(served, "index.html");
    response.resume();
    return response.headers["content-security-policy"];
  };

  it("holds a guarded page to the policy the shell gives the app's window", async () => {
    expect(await policyOf(await site(undefined, false, true))).toBe(shell.app.security.csp);
  });

  it("leaves a page that is not guarded without a policy", async () => {
    expect(await policyOf(await site())).toBeUndefined();
  });
});

describe("serve's connections", () => {
  it("names the requests a connection carried and that the page closed it", async () => {
    const served = await site();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    await read(served, "index.html", agent);
    await read(served, "index.html", agent);
    expect(served.connections(0)).toEqual([
      expect.objectContaining({ requests: 2, closed: undefined }),
    ]);

    agent.destroy();
    await expect
      .poll(() => served.connections(0), { timeout: 5000 })
      .toEqual([expect.objectContaining({ requests: 2, how: "ended" })]);
    // A connection that closed before a load began is not one the load waited on.
    expect(served.connections(Date.now() + 1)).toEqual([]);
  });

  it("keeps an idle connection for the page's next load, and closes it once it stops", async () => {
    const served = await site();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    cleanups.push(() => agent.destroy());
    await read(served, "index.html", agent);

    // Longer than the 6 s after which Node closes an idle connection by itself.
    await new Promise((done) => setTimeout(done, 7000));
    await read(served, "index.html", agent);
    expect(served.connections(0)).toEqual([
      expect.objectContaining({ requests: 2, closed: undefined }),
    ]);

    served.close();
    await expect
      .poll(() => served.connections(0), { timeout: 5000 })
      .toEqual([expect.objectContaining({ requests: 2, how: "ended" })]);
  }, 15_000);

  it("closes a connection it is still answering once it stops", async () => {
    const served = await site();
    const { response } = await ask(served, "big.bin");
    response.on("error", () => undefined);
    served.close();
    await expect
      .poll(() => served.connections(0).every((link) => link.closed !== undefined))
      .toBe(true);
  });
});

describe("openServed", () => {
  it("names only the connections open during a load that timed out", async () => {
    const served = await site();
    // A connection the server answered and closed before the load began.
    await read(served, "index.html", new Agent({ keepAlive: false }));
    await expect
      .poll(() => served.connections(0).every((link) => link.closed !== undefined))
      .toBe(true);
    // Longer ago than a load still names a closed connection.
    await new Promise((done) => setTimeout(done, 1100));
    const held = new Agent({ keepAlive: true, maxSockets: 1 });
    cleanups.push(() => held.destroy());
    // A page whose load reads one answer over a kept connection, then times out.
    const page = {
      on: () => undefined,
      off: () => undefined,
      goto: async () => {
        await read(served, "index.html", held);
        throw Object.assign(new Error("page.goto: Timeout 30000ms exceeded."), {
          name: "TimeoutError",
        });
      },
    };

    const failure = await openServed(page, served).catch((error: Error) => error);
    expect(failure.message).toMatch(
      /\nConnections open during the load, or closed up to 1000 ms before it:\n {2}opened at \d+ ms, 1 requests, last answered at \d+ ms, open$/u,
    );
  });

  it("names the connection a page loaded again on, when that load ends without an answer", async () => {
    const served = await site();
    const held = new Agent({ keepAlive: true, maxSockets: 1 });
    const page = {
      on: () => undefined,
      off: () => undefined,
      goto: () => read(served, "index.html", held),
      reload: async () => {
        throw new Error("page.reload: Connection terminated unexpectedly");
      },
    };
    await openServed(page, served);
    // The connection closes just before the page loads again.
    held.destroy();
    await expect
      .poll(() => served.connections(0).every((link) => link.closed !== undefined))
      .toBe(true);

    const failure = await reloadServed(page).catch((error: Error) => error);
    expect(failure.message).toMatch(
      /^page\.reload: Connection terminated unexpectedly\n[^]*\n {2}opened at -?\d+ ms, 1 requests, last answered at -?\d+ ms, closed at -?\d+ ms \(ended\)$/u,
    );
  });

  /** A page whose load ends at once and that says whether it is isolated across origins. */
  const loaded = (isolated: boolean) => ({
    on: () => undefined,
    off: () => undefined,
    goto: async () => undefined,
    evaluate: async () => isolated,
  });

  it("stops a measurement page that loaded without its isolation", async () => {
    const served = await site(undefined, true);
    const failure = await openServed(loaded(false), served).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toMatch(/^harness_page_not_isolated: http:\/\/127\.0\.0\.1:\d+\/ /u);
  });

  it("opens a measurement page that loaded isolated", async () => {
    const served = await site(undefined, true);
    await expect(openServed(loaded(true), served)).resolves.toBeUndefined();
  });

  it("asks a check page nothing about isolation, which it never has", async () => {
    const served = await site();
    const page = {
      ...loaded(false),
      evaluate: async () => {
        throw new Error("a check page was asked whether it is isolated");
      },
    };
    await expect(openServed(page, served)).resolves.toBeUndefined();
  });
});

describe("serve's closed connections", () => {
  it("forgets a closed connection once it has been closed longer than a minute", async () => {
    let now = 0;
    const served = await site(() => now);
    const once = () => read(served, "index.html", new Agent({ keepAlive: false }));
    const closedAt = () => served.connections(0).map((link) => link.closed);

    await once();
    await expect.poll(closedAt).toEqual([0]);
    now = 60_000;
    await once();
    // Closed a minute ago exactly, the first is still kept.
    await expect.poll(closedAt).toEqual([0, 60_000]);
    now = 60_001;
    await once();
    await expect.poll(closedAt).toEqual([60_000, 60_001]);
  });
});
