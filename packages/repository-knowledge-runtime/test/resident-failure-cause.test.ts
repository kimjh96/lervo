import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vitest";

import { ResidentStepError } from "../src/failure.js";
import { residentCycleFailure } from "../src/resident-cycle-failure.js";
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
