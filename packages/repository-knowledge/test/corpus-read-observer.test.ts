import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { CorpusReadObserver } from "../src/corpus-read-observer.js";
import type { RepositoryScanFingerprint } from "../src/scan-fingerprint.js";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** What a walk of `root` found, in the parts that say which stamp a publication has. */
const walkOf = (root: string, files: RepositoryScanFingerprint["files"]) =>
  ({ root, files, directories: new Map([[root, "listing"]]) }) as RepositoryScanFingerprint;

const walkedStamp = (stamp: string, racy: boolean) => ({
  ...{ absolute: join(tmpdir(), stamp), stamp, racy },
  bytesRead: true,
});

it("takes a walked publication's stamp from the scan, unless that stamp is racy", () => {
  const observer = new CorpusReadObserver(tmpdir());
  const { publication } = observer.stamps(
    walkOf(
      tmpdir(),
      new Map([
        ["docs/settled.md", walkedStamp("settled", false)],
        ["docs/racy.md", walkedStamp("racy", true)],
      ]),
    ),
  );
  expect(publication("docs/settled.md")).toEqual({ stamp: "settled", walked: true });
  expect(publication("docs/racy.md")).toBeUndefined();
});

it("says of a publication beyond the walk that its folders were not walked", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-corpus-reads-"));
  roots.push(root);
  const path = "docs/beyond.md";
  await mkdir(resolve(root, "docs"));
  await writeFile(resolve(root, path), "# Beyond\n");
  // A file just written has a stamp that vouches for nothing yet.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  const observer = new CorpusReadObserver(root);
  const walked = walkOf(root, new Map());
  expect(observer.stamps(walked).publication(path)).toBeUndefined();
  await observer.publications([path], walked);
  expect(observer.stamps(walked).publication(path)).toMatchObject({ walked: false });
});
