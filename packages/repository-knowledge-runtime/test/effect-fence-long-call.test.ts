import { existsSync, writeFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { sweepSourceFences, type Fixture } from "./effect-fence-sweep.js";
import { fixture } from "./fixture.js";

// Every refusal is recorded where it is raised, so the sweep can tell which fence refused.
vi.mock("../src/failure.js", async (load) =>
  (await import("./fence-refusal-recorder.js")).recordingFailureModule(
    await load<typeof import("../src/failure.js")>(),
  ),
);

const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** Makes the provider hold its first normalization answer until `released` exists. */
async function holdNormalization(f: Fixture, started: string, released: string): Promise<void> {
  const script = await readFile(f.executable, "utf8");
  const answer = "if(request.envelope){";
  expect(script.split(answer)).toHaveLength(2);
  await writeFile(
    f.executable,
    script
      .replace(
        "import {appendFileSync,",
        "import {writeFileSync as mark} from 'node:fs';import {appendFileSync,",
      )
      .replace(
        answer,
        `${answer}mark(${JSON.stringify(started)},'');while(!existsSync(${JSON.stringify(released)}))await new Promise(done=>setTimeout(done,20));`,
      ),
  );
}

// A call that outlives the poll's interval is the only one that polls, so without this hold the
// host's load decides whether an edit ever lands at a poll inside a normalization call.
it(
  "refuses the candidate after an edit that a poll inside a long normalization call missed",
  { timeout: 600_000 },
  async () => {
    const f = await fixture(true, true);
    fixtures.push(f);
    const started = resolve(f.directory, "normalization-started");
    const released = resolve(f.directory, "normalization-released");
    await holdNormalization(f, started, released);
    const result = await sweepSourceFences({
      f,
      mutatedPath: "src/runtime.ts",
      cycles: 60,
      at: "decision",
      // While the provider holds its answer, only the poll of that call can ask.
      inject: () => {
        if (!existsSync(started) || existsSync(released)) return false;
        writeFileSync(released, "");
        return true;
      },
      done: async () => existsSync(released),
    });
    expect(result.injected).toEqual([expect.stringMatching(/^provider-call\.ts:/u)]);
    expect(result.violations).toEqual([]);
    expect(result.unfenced).toEqual([]);
  },
);
