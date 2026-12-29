import { promisify } from "node:util";
import { execFile } from "@lervo/bounded-process";
import {
  canonicalJson,
  practicePublicPath,
  readObservedSourceText,
  sanitizePracticeText,
  scanConfiguredRepositoryKnowledge,
  sha256,
  type ReusablePractice,
} from "@lervo/repository-knowledge";
import { repositoryPathWithinScope } from "@lervo/work-controller";
import type { PracticeEvidence, PracticeWorkRecord } from "./practice-state.js";
import { disclosePracticeWork } from "./practice-disclosure.js";

const execute = promisify(execFile);

/** ADR-0543: what one candidate may keep and disclose of the work it came from. */
export const PRACTICE_EVIDENCE_BYTES = 32 * 1024;

/** Git blobs cannot follow a working-tree symlink, and only observed, hash-bound bytes are cited. */
export async function retainPracticeEvidence(
  root: string,
  work: PracticeWorkRecord,
  procedure: ReusablePractice,
  readRoots: string[],
  ownerResponse?: PracticeEvidence["ownerResponse"],
  readablePaths?: string[],
): Promise<PracticeEvidence> {
  const scan = procedure.sourcePaths.length
    ? (await scanConfiguredRepositoryKnowledge(root)).scan
    : null;
  const excerpts: PracticeEvidence["excerpts"] = [];
  for (const path of procedure.sourcePaths) {
    if (
      !practicePublicPath(path) ||
      !readRoots.some((r) => repositoryPathWithinScope(path, r)) ||
      (!work.stopCommit && !work.changedFiles.some((f) => f.path === path && f.after !== null))
    )
      throw new TypeError("Practice source is outside the read scope.");
    const source = scan?.sources.find((s) => s.path === path && s.status === "included");
    const unheld = source?.contentRetention !== undefined;
    if (!source?.contentHash || (source.content === undefined && !unheld))
      throw new TypeError("Practice source is excluded by the scanner.");
    const changed = work.changedFiles.find((f) => f.path === path);
    let bytes: Buffer;
    if (changed?.after) {
      if (source.contentHash !== changed.after)
        throw new TypeError("Practice source changed after observation.");
      // An observed-only (ADR-0544) or deferred (ADR-0831) source is reread and must still match
      // its observed hash.
      bytes = Buffer.from(source.content ?? (await readObservedSourceText(root, source)), "utf8");
    } else {
      const { stdout: tree } = await execute(
        "git",
        ["-C", root, "ls-tree", work.stopCommit!, "--", path],
        { maxBuffer: 4096 },
      );
      if (!/^100(?:644|755) blob [a-f0-9]+\t/u.test(tree))
        throw new TypeError("Practice source is absent at the observed revision.");
      const { stdout } = await execute("git", ["-C", root, "show", `${work.stopCommit}:${path}`], {
        encoding: "buffer",
        maxBuffer: 1024 * 1024,
        timeout: 2000,
      });
      bytes = stdout;
    }
    const hash = sha256(bytes);
    const excerpt = bytes.subarray(0, 8192).toString("utf8");
    excerpts.push({ path, contentHash: hash, text: sanitizePracticeText(excerpt) });
  }
  const bundle = {
    work: disclosePracticeWork(work, readRoots, readablePaths),
    procedure,
    excerpts,
    ...(ownerResponse === undefined
      ? {}
      : {
          ownerResponse: {
            ...ownerResponse,
            excerpt: disclosePracticeWork(
              { ...work, reply: ownerResponse.excerpt },
              readRoots,
              readablePaths,
            ).reply,
          },
        }),
  };
  if (Buffer.byteLength(canonicalJson(bundle)) > PRACTICE_EVIDENCE_BYTES)
    throw new TypeError("Practice evidence exceeds 32 KiB.");
  if (sanitizePracticeText(canonicalJson(procedure)) !== canonicalJson(procedure))
    throw new TypeError("Practice contains private data.");
  return { ...bundle, evidenceHash: sha256(canonicalJson(bundle)) };
}
