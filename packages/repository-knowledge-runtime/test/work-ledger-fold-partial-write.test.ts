import * as fs from "node:fs";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EMPTY_WORK_LEDGER } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { writeWorkLedgerFoldFile } from "../src/work-ledger-fold-file.js";

// The write of a temporary file can fail after the file is made, as a full disk does; only the
// module's own writes go through this, so every other call keeps the real file system.
const failing = vi.hoisted(() => ({ code: null as string | null }));
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      const [path, , options] = args;
      if (failing.code === null || typeof path !== "string" || !path.endsWith(".tmp"))
        return actual.writeFileSync(...args);
      // Made, then not written: what ENOSPC or EDQUOT leaves behind.
      actual.writeFileSync(path, "", options);
      throw Object.assign(new Error(failing.code), { code: failing.code });
    },
  };
});

const directories: string[] = [];
afterEach(() => {
  failing.code = null;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it.each(["ENOSPC", "EDQUOT"])(
  "leaves no temporary file beside the fold when a write fails partway with %s (pli_690d21d3)",
  (code) => {
    const data = mkdtempSync(join(tmpdir(), "lervo-fold-partial-"));
    directories.push(data);
    failing.code = code;
    const fold = { ledger: EMPTY_WORK_LEDGER, seq: 9, eventId: "evt_9", eventHash: "h_9" };
    for (let attempt = 0; attempt < 5; attempt += 1)
      expect(writeWorkLedgerFoldFile(data, fold)).toEqual({
        reason: "unwritable",
        bytes: null,
        code,
      });
    expect(readdirSync(join(data, "work-ledger"))).toEqual([]);
    // Once the disk takes it again, the fold is kept.
    failing.code = null;
    expect(writeWorkLedgerFoldFile(data, fold)).toBe("kept");
    expect(readdirSync(join(data, "work-ledger"))).toEqual(["fold.json"]);
  },
);
