// ADR-1125: a suspicion nobody can ask is left out of the joined question and holds back no other.
import { expect, it } from "vitest";

import { askableFinding } from "../src/document-freshness-askable-question.js";
import type { DocumentFreshnessFindingV1 } from "../src/document-freshness-contract.js";
import type { QueuedDocumentFreshnessSuspicion } from "../src/document-freshness-suspicion-queue.js";

/** One open suspicion that names `path`; `name` tells apart those that name the same one. */
const suspicion = (name: string, path = name) =>
  ({
    suspicionSetId: name,
    document: { reasons: [{ reason: "path_changed", target: `path:${path}`, line: 1, via: null }] },
  }) as unknown as QueuedDocumentFreshnessSuspicion;

/** What is asked over `open`, newest first, when `unaskable` says which questions are given up. */
async function asked(
  open: QueuedDocumentFreshnessSuspicion[],
  unaskable: (names: string[]) => string[] | null,
) {
  const seen: string[] = [];
  const finding = await askableFinding({
    open,
    findingOf: async (part) => {
      const names = part.map((item) => item.suspicionSetId);
      seen.push(names.join());
      return { findingDigest: names.join() } as DocumentFreshnessFindingV1;
    },
    givenUp: ({ findingDigest }) => unaskable(findingDigest.split(",")),
  });
  return { question: finding.findingDigest, questions: seen.length };
}
/** Every question that holds one of `names` is given up, and the paths tell which. */
const barred =
  (...names: string[]) =>
  (question: string[]) => {
    const found = names.filter((name) => question.includes(name));
    return found.length === 0 ? null : found;
  };
/** The same, with no path that tells which. */
const barredUnnamed =
  (...names: string[]) =>
  (question: string[]) =>
    barred(...names)(question) === null ? null : [];
const open = ["d", "c", "b", "a"].map((name) => suspicion(name));

it("asks all of them while the question was not given up", async () => {
  expect(await asked(open, () => null)).toEqual({ question: "d,c,b,a", questions: 1 });
});

it.each([
  ["an old one", ["a"], "d,c,b"],
  ["the newest", ["d"], "c,b,a"],
  ["several", ["d", "b"], "c,a"],
])("leaves out %s whose path kept the evidence from being whole", async (_, names, rest) => {
  expect(await asked(open, barred(...names))).toEqual({ question: rest, questions: 2 });
});

it("halves toward the newest when nothing tells which one it is", async () => {
  expect((await asked(open, barredUnnamed("a"))).question).toBe("d,c");
  expect((await asked(open, barredUnnamed("c"))).question).toBe("d");
  // The newest cannot be asked alone either, so the others are.
  expect((await asked(open, barredUnnamed("d"))).question).toBe("c,b,a");
});

it("tries the newer part when every one names the path, since an older base changes more", async () => {
  const same = ["new", "old"].map((name) => suspicion(name, "src"));
  const tooMany = (question: string[]) => (question.includes("old") ? ["src"] : null);
  expect((await asked(same, tooMany)).question).toBe("new");
});

it("leaves out all that name the path of one that cannot be asked alone", async () => {
  const many = Array.from({ length: 40 }, (_, at) => suspicion(`log${at}`, "logs/run.ts"));
  const unreadable = (question: string[]) =>
    question.some((name) => name.startsWith("log")) ? ["logs/run.ts"] : null;
  expect((await asked([...many, suspicion("other")], unreadable)).question).toBe("other");
});

it("keeps the whole question when nothing smaller can be asked", async () => {
  expect((await asked(open, barred("a", "b", "c", "d"))).question).toBe("d,c,b,a");
  // A path that no suspicion names, such as a broken link's, stands in every question.
  expect(await asked(open, () => ["docs/gone.md"])).toEqual({ question: "d,c,b,a", questions: 1 });
});

it.each([
  ["a path it names", "src/data.bin", "src/data.bin"],
  ["a path below a folder it names", "src/icons", "src/icons/a.png"],
  ["a path below a folder it names with a slash", "src/icons/", "src/icons/a.png"],
])("leaves out one reason of a suspicion for %s, and asks its others", async (_, named, path) => {
  const reasons = [named, "src/a.ts", "src/icons-list.ts"].map((target) => ({
    ...{ reason: "path_changed", target: `path:${target}`, line: 1, via: null },
  }));
  const one = {
    suspicionSetId: "one",
    document: { documentPath: "docs/one.md", reasons },
  } as unknown as QueuedDocumentFreshnessSuspicion;
  const findingOf = async (part: readonly QueuedDocumentFreshnessSuspicion[]) =>
    ({
      findingDigest: part
        .flatMap(({ suspicionSetId, document }) =>
          document.reasons.map(
            ({ target }) => `${suspicionSetId} ${document.documentPath} ${target}`,
          ),
        )
        .join(),
    }) as DocumentFreshnessFindingV1;
  const finding = await askableFinding({
    open: [one],
    findingOf,
    givenUp: ({ findingDigest }) => (findingDigest.includes(`path:${named},`) ? [path] : null),
  });
  expect(finding.findingDigest).toBe(
    "one docs/one.md path:src/a.ts,one docs/one.md path:src/icons-list.ts",
  );
});

it("looks past a bounded number of given-up questions", async () => {
  const many = Array.from({ length: 64 }, (_, at) => suspicion(`s${at}`));
  const { question, questions } = await asked(many, () => []);
  expect(question.split(",")).toHaveLength(64);
  expect(questions).toBeLessThanOrEqual(17);
});
