import { type WorkAgent } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import type { StartRunner } from "../src/work-wait.js";
import { readJson, requestPath, type HandedRunRequest } from "../src/work-wait-files.js";
import { writeHandedRunEnd } from "../src/work-wait-end.js";
import { runHandedProgram } from "../src/work-wait-runner.js";
import { ownWorkText } from "../src/work-command-text.js";
import { ownWork } from "../src/work-own-records.js";
import { caller, io, useSessionFixture } from "./agent-session-fixture.js";

import { given, setup, type Answer, type Setup } from "./work-command-fixture.js";

useSessionFixture();

describe("lervo work wait: a wait the agent hands Lervo (ADR-0730)", () => {
  /** Runs `lervo work wait` as Orin, with `--json` before the program. */
  async function wait(at: Setup, args: string[], startRunner?: StartRunner): Promise<Answer> {
    const session = io(at.root);
    const dash = args.indexOf("--");
    const head = dash < 0 ? args : args.slice(0, dash);
    const tail = dash < 0 ? [] : args.slice(dash);
    const code = await runWorkCommand(
      ["wait", ...head, "--json", ...tail],
      session.value,
      caller(at.orin),
      startRunner,
    );
    const output = session.stdout.join("");
    return {
      code,
      text: output + session.stderr.join(""),
      ...(output === "" ? {} : (JSON.parse(output) as object)),
    };
  }

  it("hands the turn's record a time, which holds it with its worker and lists it", async () => {
    const at = await setup();
    const record = await given(at);
    const answer = (await wait(at, ["--until", "2h"])) as Answer & {
      wait?: { itemId: string; on: string; until: string; output: string | null };
    };
    expect(answer.code, answer.text).toBe(0);
    expect(answer.wait).toMatchObject({ itemId: record.itemId, on: "time", output: null });
    const ledger = await at.store((storage) => readWorkLedger(storage));
    expect(ledger.waits.get(record.itemId)).toMatchObject({ on: "time", ended: null });
    const own = ownWork(ledger, record.worker as WorkAgent);
    expect(own.move).toEqual([]);
    expect(ownWorkText(own, record.worker as WorkAgent)).toBe(
      `Waiting:\n- ${record.itemId} "Write the parser": waits until ${answer.wait!.until}, as you handed Lervo\n`,
    );
  });

  it("makes the turn's record wait for another record with --for (ADR-0737)", async () => {
    const at = await setup();
    const record = await given(at);
    const release = await at.run(
      at.juno,
      "assign",
      "--to",
      at.juno,
      "--title",
      "Release the CLI",
      "--done-when",
      "It is published",
    );
    expect(release.code, release.text).toBe(0);
    const releaseId = release.record!.itemId;
    const answer = (await wait(at, ["--for", releaseId])) as Answer & {
      wait?: { itemId: string; on: string; forItemId: string };
    };
    expect(answer.code, answer.text).toBe(0);
    expect(answer.wait).toEqual({ itemId: record.itemId, on: "record", forItemId: releaseId });
    const ledger = await at.store((storage) => readWorkLedger(storage));
    expect(ledger.records.get(record.itemId)?.after).toEqual([releaseId]);
    expect(ledger.causes.get(record.itemId)).toBe("waits_for");
    // It goes alone, and names a record.
    const usage = { code: 1, error: { code: "work_usage" } };
    expect(await wait(at, ["--for", releaseId, "--until", "2h"])).toMatchObject(usage);
    expect(await wait(at, ["--for", "nope"])).toMatchObject(usage);
  });

  it("runs the program apart, and its end calls the worker with how it ended", async () => {
    const at = await setup();
    const record = await given(at);
    let finished: Promise<number> | null = null;
    let request: HandedRunRequest | null = null;
    // The runner, in this process: it runs the program and writes the end to the real records.
    const inProcess: StartRunner = (directory) =>
      new Promise((resolve) => {
        finished = (async () => {
          request = await readJson<HandedRunRequest>(requestPath(directory));
          return runHandedProgram(directory, {
            now: () => new Date(),
            tell: (line) =>
              resolve(
                line === "started"
                  ? { ok: true, pid: process.pid, stop: () => undefined }
                  : { ok: false, code: line },
              ),
            end: (handed, exit) => writeHandedRunEnd(handed, exit, new Date()),
            endRetryMs: [50],
          });
        })();
      });
    const program = [process.execPath, "-e", "setTimeout(() => process.exit(4), 300)"];
    const answer = (await wait(
      at,
      ["--run", "--within", "90m", "--", ...program],
      inProcess,
    )) as Answer & {
      wait?: { on: string; output: string };
    };
    expect(answer.code, answer.text).toBe(0);
    expect(answer.wait).toMatchObject({ on: "run" });
    expect(answer.wait!.output).toMatch(/work-waits\/pli_\w+-\d+\/output\.log$/u);
    expect(request).toMatchObject({ itemId: record.itemId, program, cwd: at.root });
    const held = await at.store((storage) => readWorkLedger(storage));
    expect(held.waits.get(record.itemId)).toMatchObject({ on: "run", ended: null });
    expect(await finished).toBe(0);
    const ledger = await at.store((storage) => readWorkLedger(storage));
    expect(ledger.waits.get(record.itemId)).toMatchObject({
      ended: "met",
      exit: { exitCode: 4, signal: null },
    });
    const after = ledger.records.get(record.itemId)!;
    expect(after.callRevision).toBe(after.revision);
    expect(after).toMatchObject({ again: false });
  });

  it("starts nothing for work that is not the caller's move, and writes nothing when it cannot start", async () => {
    const at = await setup();
    const record = await given(at);
    let started = 0;
    const counting: StartRunner = async () => {
      started += 1;
      return { ok: false, code: "ENOENT" };
    };
    const session = io(at.root);
    const code = await runWorkCommand(
      ["wait", record.itemId, "--run", "--json", "--", "true"],
      session.value,
      caller(at.juno),
      counting,
    );
    expect(code).toBe(1);
    expect(JSON.parse(session.stdout.join(""))).toMatchObject({
      error: { code: "work_not_yours" },
    });
    expect(started).toBe(0);
    const failed = await wait(at, ["--run", "--", "/nonexistent/program"], counting);
    expect(failed).toMatchObject({ code: 1, error: { code: "work_wait_not_started" } });
    expect(started).toBe(1);
    const ledger = await at.store((storage) => readWorkLedger(storage));
    expect(ledger.waits.get(record.itemId)).toBeUndefined();
  });

  it("refuses both forms at once, a program without --run, and times out of bounds", async () => {
    const at = await setup();
    await given(at);
    for (const args of [
      ["--run", "--until", "2h", "--", "true"],
      ["--run"],
      ["--until", "2h", "--", "true"],
      ["--until", "30s"],
      ["--until", "25h"],
      ["--until", "yesterday"],
      ["--run", "--within", "25h", "--", "true"],
    ])
      expect(await wait(at, args), args.join(" ")).toMatchObject({
        code: 1,
        error: { code: "work_usage" },
      });
    const session = io(at.root);
    expect(
      await runWorkCommand(["done", "--json", "--", "true"], session.value, caller(at.orin)),
    ).toBe(1);
    expect(JSON.parse(session.stdout.join(""))).toMatchObject({ error: { code: "work_usage" } });
  });
});
