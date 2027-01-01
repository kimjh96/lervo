// ADR-1220: what a log that a serving process keeps open holds, and when it is opened anew.
import { appendFileSync, readFileSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appendToFile, keepAppendFiles, withKeptAppendFiles } from "../src/kept-append-file.js";

let root: string;
let log: string;
let keeper: ReturnType<typeof keepAppendFiles>;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-kept-append-"));
  log = join(root, "day.jsonl");
  keeper = keepAppendFiles();
});
afterEach(async () => {
  keeper.close();
  await rm(root, { recursive: true });
});
const append = (text: string, path = log) =>
  withKeptAppendFiles(keeper, () => appendToFile(path, text));
const read = (path = log) => readFileSync(path, "utf8");

describe("a log a process keeps open", () => {
  it("is opened once, owner-only, and adds beside what others add", () => {
    const held = vi.spyOn(keeper, "hold");
    append("a\n");
    appendFileSync(log, "other\n");
    append("b\n");
    expect(read()).toBe("a\nother\nb\n");
    expect(statSync(log).mode & 0o777).toBe(0o600);
    const [first, second] = held.mock.results.map(({ value }) => value as unknown);
    expect(second).toBe(first);
  });

  it("is opened anew when its file was removed or another took its place", () => {
    append("a\n");
    rmSync(log);
    append("b\n");
    expect(read()).toBe("b\n");
    renameSync(log, `${log}.old`);
    appendFileSync(log, "new\n");
    append("c\n");
    expect(read()).toBe("new\nc\n");
    expect(read(`${log}.old`)).toBe("b\n");
  });

  it("gives back the one unused the longest past four, and all when the process ends", () => {
    const held = vi.spyOn(keeper, "hold");
    for (const name of ["1", "2", "3", "4", "1", "5", "1", "2"]) append("x\n", join(root, name));
    const opened = held.mock.results.map(({ value }) => value as { descriptor: number });
    expect(opened[4]).toBe(opened[0]);
    expect(opened[6]).toBe(opened[0]);
    expect(opened[7]).not.toBe(opened[1]);
    keeper.close();
    append("x\n", join(root, "1"));
    expect(held.mock.results.at(-1)!.value).not.toBe(opened[0]);
    expect(read(join(root, "1"))).toBe("x\n".repeat(4));
  });

  it("is never followed through a link", () => {
    symlinkSync(join(root, "elsewhere"), log);
    expect(() => append("a\n")).toThrow(expect.objectContaining({ code: "ELOOP" }));
  });
});

it("opens and closes the log of a process that keeps none", () => {
  appendToFile(log, "a\n");
  appendToFile(log, "b\n");
  expect(read()).toBe("a\nb\n");
});
