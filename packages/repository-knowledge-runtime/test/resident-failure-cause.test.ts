import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vitest";

import { ResidentStepError } from "../src/failure.js";
import { residentCycleFailure } from "../src/resident-cycle-failure.js";
import { readResidentCycleState, writeResidentCycleState } from "../src/resident-cycle-state.js";
import { residentFailureCause } from "../src/resident-failure-cause.js";

const SECRET = "/Users/someone/private";

function failingStatement(): unknown {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(`select * from "${SECRET}"`);
  } catch (error) {
    return error;
  } finally {
    database.close();
  }
  return null;
}

it("tells SQLite's own result code and the function, since its errors share one code", () => {
  expect(residentFailureCause(failingStatement())).toBe(
    "Error ERR_SQLITE_ERROR 1 in failingStatement",
  );
});

it("names a system error, a stopped process, and the error behind another", async () => {
  const missing = await readFile(`${SECRET}/none`).catch((error: unknown) => error);
  expect(residentFailureCause(missing)).toBe("Error ENOENT");
  const stopped = await new Promise((resolve) =>
    execFile("sleep", ["5"], { timeout: 20 }, (error) => resolve(error)),
  );
  expect(residentFailureCause(stopped)).toBe("Error SIGTERM");
  function wrap() {
    return new TypeError(`fetch failed at ${SECRET}`, { cause: { code: "ETIMEDOUT" } });
  }
  expect(residentFailureCause(wrap())).toBe("TypeError in wrap, caused by ETIMEDOUT");
});

it("never tells a message, also one that looks like a stack or a name", () => {
  const error = Object.assign(new Error(`x\n    at secretName (${SECRET}/file.js:1:1)`), {
    name: `Error ${SECRET}`,
    code: `E ${SECRET}`,
    signal: SECRET,
    errcode: SECRET,
  });
  expect(residentFailureCause(error) ?? "").not.toMatch(/secretName|private/u);
  for (const nothing of [null, undefined, "text", 7, {}, { name: SECRET }])
    expect(residentFailureCause(nothing)).toBeNull();
});

it("names no function when the stack does not hold the message", () => {
  const error = new Error("first");
  error.stack = "Error: a child's words\n    at childFunction (/child.js:1:1)";
  expect(residentFailureCause(error)).toBe("Error");
});

it("keeps names of any length readable in the resident's state", async () => {
  const name = `Error_${"x".repeat(62)}`;
  const named = (cause?: Error) => {
    const error = Object.assign(new Error("m", { cause }), {
      name,
      code: "E".repeat(60),
      errcode: 1_234_567_890,
    });
    error.stack = `m\n    at ${"f".repeat(80)} (/f.js:1:1)`;
    return error;
  };
  const error = named(named());
  expect(residentFailureCause(error)!.length).toBeGreaterThan(300);
  const root = await mkdtemp(join(tmpdir(), "lervo-resident-failure-"));
  try {
    const lastFailure = { ...residentCycleFailure(error, root), at: new Date().toISOString() };
    await writeResidentCycleState(root, {
      schemaVersion: 1,
      fingerprint: null,
      lastCycleAt: null,
      lastResult: "failed",
      idleStreak: 0,
      nextReconcileAt: null,
      lastFailure,
    });
    expect((await readResidentCycleState(root))?.lastFailure).toEqual(lastFailure);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps a coded failure as it was, and a resident's own finding with its message", () => {
  expect(residentCycleFailure({ code: "provider_failure", name: "Error" }, "/r")).toEqual({
    code: "provider_failure",
    detail: null,
  });
  expect(residentCycleFailure({ code: "ENOENT" }, "/r")).toEqual({
    code: "unclassified_failure",
    detail: "ENOENT",
  });
  expect(
    residentCycleFailure(new ResidentStepError("resident_deadline_in_past", "retention"), "/r"),
  ).toEqual({
    code: "resident_deadline_in_past",
    detail: "The resident's retention deadline came back in the past.",
  });
});
