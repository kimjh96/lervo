import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, it } from "vitest";

import { heldRecord } from "../src/change-channel-held-record.js";

const KILLS = 8;
const source = resolve(import.meta.dirname, "../src/change-channel-held-record.ts");
const hooks = resolve(import.meta.dirname, "support/register-workspace-source.mjs");
let root: string;
let path: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lervo-held-record-"));
  path = join(root, "records", "subscriber-a.json");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const read = () => JSON.parse(readFileSync(path, "utf8")) as unknown;

it("changes the record in the file it holds, and replaces one that was removed or has no room", () => {
  const record = heldRecord(path);
  record.write({ seq: 9 });
  const { ino } = statSync(path);
  record.write({ seq: 10 });
  expect(read()).toEqual({ seq: 10 });
  expect(statSync(path).ino).toBe(ino);

  rmSync(path);
  record.write({ seq: 11 });
  expect(read()).toEqual({ seq: 11 });

  const detail = "x".repeat(3_000);
  record.write({ seq: 12, detail });
  expect(read()).toEqual({ seq: 12, detail });
  record.write({ seq: 13 });
  expect(read()).toEqual({ seq: 13 });
  record.close();
  expect(readdirSync(join(root, "records"))).toEqual(["subscriber-a.json"]);
});

it("leaves a file another put at its path whole, and takes the path back", () => {
  const record = heldRecord(path);
  record.write({ seq: 1 });
  rmSync(path);
  writeFileSync(path, "another");
  record.write({ seq: 2 });
  expect(read()).toEqual({ seq: 2 });
  record.close();
});

it("throws why a record was not written, and writes the next one", () => {
  writeFileSync(join(root, "records"), "a file");
  const record = heldRecord(path);
  expect(() => record.write({ seq: 1 })).toThrow(/EEXIST|ENOTDIR/u);
  rmSync(join(root, "records"));
  mkdirSync(join(root, "records"));
  record.write({ seq: 2 });
  expect(read()).toEqual({ seq: 2 });
  record.close();
});

it("is whole to a reader, and after its writer is killed", async () => {
  const script = `
    const { heldRecord } = await import(${JSON.stringify(pathToFileURL(source).href)});
    const record = heldRecord(${JSON.stringify(path)});
    for (let seq = 0; ; seq += 1) record.write({ seq, same: seq, fill: "y".repeat(seq % 900) });
  `;
  for (let kill = 0; kill < KILLS; kill += 1) {
    rmSync(path, { force: true });
    const writer = spawn(
      process.execPath,
      ["--import", pathToFileURL(hooks).href, "--input-type=module", "-e", script],
      { stdio: "ignore" },
    );
    const ended = once(writer, "exit");
    while (!existsSync(path)) await new Promise((done) => setTimeout(done, 5));
    for (let reading = 0; reading < 200; reading += 1) {
      const { seq, same } = read() as { seq: number; same: number };
      expect(same).toBe(seq);
    }
    writer.kill("SIGKILL");
    await ended;
    const { seq, same } = read() as { seq: number; same: number };
    expect(same).toBe(seq);
  }
}, 60_000);
