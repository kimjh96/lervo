// The check pages' server names only the requests it is still answering, so a load that times out
// reports what it waits for and never a request that already ended.
import { request, type IncomingMessage } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error The harness page helpers are a plain build script without type declarations.
import { serve } from "../scripts/harness-page.mjs";

type Site = {
  url: string;
  pending: () => { path: string; state: string }[];
  close: () => void;
};

// Larger than a loopback socket's buffers, so a reader that stops reading holds the answer open.
const BIG = 64 * 1024 * 1024;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function site(): Promise<Site> {
  const directory = await mkdtemp(join(tmpdir(), "harness-page-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "index.html"), "<p>ready</p>");
  await writeFile(join(directory, "big.bin"), Buffer.alloc(BIG));
  const served = (await serve(directory)) as Site;
  cleanups.push(() => served.close());
  return served;
}

/** Asks for `path` and resolves once the answer's head arrives, before any of its body is read. */
function ask(served: Site, path: string) {
  return new Promise<{ response: IncomingMessage; cut: () => void }>((done, fail) => {
    const asked = request(new URL(path, served.url), (response) => {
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
