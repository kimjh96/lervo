import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { failureCode, readFailureLine, saveFailureLine } from "../src/work-save-failures.js";

describe("why the work link could not save something (pli_6e2c6336)", () => {
  it("names the line, the try, the error with its code, and its causes, on one line", () => {
    const cause = Object.assign(new Error("payload\ninvalid"), { code: "event_invalid" });
    const error = Object.assign(
      new Error("The stored event does not satisfy a schema.", { cause }),
      {
        name: "EventStoreError",
        code: "integrity_failed",
      },
    );
    expect(saveFailureLine("work_turn_unrecorded", 2, error)).toBe(
      'work_save_failed notice=work_turn_unrecorded try=2 error=EventStoreError:integrity_failed "The stored event does not satisfy a schema." cause=Error:event_invalid "payload"',
    );
  });

  it("replays the refusal of 2026-12-05, which no log showed", () => {
    expect(
      saveFailureLine("work_turn_unrecorded", 1, new TypeError("s.valueOf is not a function")),
    ).toBe(
      'work_save_failed notice=work_turn_unrecorded try=1 error=TypeError "s.valueOf is not a function"',
    );
  });

  it("cuts a long message, and says what was thrown when it is no error", () => {
    const line = saveFailureLine("work_stop_unsaved", 1, new Error("x".repeat(500)));
    expect(line).toContain(`"${"x".repeat(200)}"`);
    expect(line).not.toContain("x".repeat(201));
    expect(saveFailureLine("work_stop_unsaved", 1, "text")).toBe(
      "work_save_failed notice=work_stop_unsaved try=1 error=thrown=string",
    );
  });

  it("keeps a name or code only when it is an identifier, which no path or words can be", () => {
    const error = Object.assign(new Error("open /Users/someone/x"), {
      name: "Error at /Users/someone",
      code: "ENOENT /Users/someone/x",
    });
    expect(saveFailureLine("work_stop_unsaved", 1, error)).toBe(
      'work_save_failed notice=work_stop_unsaved try=1 error=Error "open /Users/someone/x"',
    );
  });
});

describe("why the work link could not read something (pli_bb8bbf91)", () => {
  it("names the line, the error with its code, and its causes, without a message", () => {
    const io = Object.assign(new Error("EACCES: permission denied, open '/repository/x'"), {
      code: "EACCES",
    });
    const store = Object.assign(new Error("store /repository did not open", { cause: io }), {
      name: "EventStoreError",
      code: "store_unreadable",
    });
    const error = new Error("records of /repository did not read", { cause: store });
    const line = readFailureLine("work_records_unreadable", error);
    expect(line).toBe(
      "work_records_unreadable error=Error cause=EventStoreError:store_unreadable cause=Error:EACCES",
    );
    expect(line).not.toContain("/repository");
  });

  it("tells a locked store from a missing table and a broken file by SQLite's own code", () => {
    // node:sqlite's code is always ERR_SQLITE_ERROR; only errcode differs (Bora, pli_985efd86).
    const directory = mkdtempSync(join(tmpdir(), "lervo-read-failure-"));
    try {
      const path = join(directory, "events.sqlite");
      const holder = new DatabaseSync(path);
      holder.exec("CREATE TABLE kept (x)");
      const lines = (run: (database: DatabaseSync) => void, file = path): string => {
        const database = new DatabaseSync(file);
        try {
          run(database);
          return "read";
        } catch (error) {
          return readFailureLine("work_records_unreadable", new Error("read", { cause: error }));
        } finally {
          database.close();
        }
      };
      const missing = lines((database) => database.prepare("SELECT * FROM absent").all());
      holder.exec("BEGIN EXCLUSIVE");
      const locked = lines((database) => database.prepare("SELECT * FROM kept").all());
      holder.exec("ROLLBACK");
      holder.close();
      const broken = join(directory, "broken.sqlite");
      writeFileSync(broken, "no database, only words that are long enough to pass for a header.");
      const notDatabase = lines(
        (database) => database.prepare("SELECT 1 FROM sqlite_master").all(),
        broken,
      );
      expect([missing, locked, notDatabase]).toEqual([
        "work_records_unreadable error=Error cause=Error:ERR_SQLITE_ERROR:1",
        "work_records_unreadable error=Error cause=Error:ERR_SQLITE_ERROR:5",
        "work_records_unreadable error=Error cause=Error:ERR_SQLITE_ERROR:26",
      ]);
      for (const line of [missing, locked, notDatabase]) {
        expect(line).not.toContain(directory);
        expect(line).not.toMatch(/locked|absent|database/u);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps errcode only as a whole number", () => {
    const odd = Object.assign(new Error("m"), { code: "c", errcode: "5 /repository" });
    const fraction = Object.assign(new Error("m"), { errcode: 5.5 });
    expect(readFailureLine("x", odd)).toBe("x error=Error:c");
    expect(readFailureLine("x", fraction)).toBe("x error=Error");
  });

  it("stops after three causes, and says what was thrown when it is no error", () => {
    let error: unknown = Object.assign(new Error("deepest"), { code: 5 });
    for (const code of ["c3", "c2", "c1", "c0"])
      error = Object.assign(new Error("m", { cause: error }), { code });
    expect(readFailureLine("owner_delegate_unreadable", error)).toBe(
      "owner_delegate_unreadable error=Error:c0 cause=Error:c1 cause=Error:c2 cause=Error:c3",
    );
    expect(readFailureLine("owner_delegate_unreadable", undefined)).toBe(
      "owner_delegate_unreadable error=thrown=undefined",
    );
  });
});

describe("the code a line that something was not saved shows (pli_c7cb2628)", () => {
  it("takes the first identifier code along the error and its causes", () => {
    const inner = Object.assign(new Error("damaged"), { code: "event_writer_coordinate_invalid" });
    expect(failureCode(inner)).toBe("event_writer_coordinate_invalid");
    expect(failureCode(new Error("save failed", { cause: inner }))).toBe(
      "event_writer_coordinate_invalid",
    );
    const outer = Object.assign(new Error("refused", { cause: inner }), {
      code: "integrity_failed",
    });
    expect(failureCode(outer)).toBe("integrity_failed");
  });

  it("follows three causes deep and no further", () => {
    const coded = Object.assign(new Error("damaged"), { code: "event_writer_coordinate_invalid" });
    const wrapped = (cause: Error, times: number): Error =>
      times === 0 ? cause : wrapped(new Error("save failed", { cause }), times - 1);
    expect(failureCode(wrapped(coded, 3))).toBe("event_writer_coordinate_invalid");
    expect(failureCode(wrapped(coded, 4))).toBeNull();
  });

  it("shows no code that could carry a path or words, nor a number, nor a thrown value", () => {
    expect(
      failureCode(Object.assign(new Error("x"), { code: "/Users/someone/.lervo" })),
    ).toBeNull();
    expect(failureCode(Object.assign(new Error("x"), { code: 5 }))).toBeNull();
    expect(failureCode(new TypeError("s.valueOf is not a function"))).toBeNull();
    expect(failureCode("text")).toBeNull();
  });
});
