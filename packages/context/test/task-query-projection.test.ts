import { expect, it } from "vitest";
import { identifySearchQuery } from "@lervo/search";
import { projectTaskQuery } from "../src/task-query-projection.js";
it("budgets actual search terms including paths and punctuation", () => {
  const intent =
    "Complete the current Lervo workforce assignment through the managed execution contract. Assignment ID: asn_12345 Task type: implementation Acceptance criteria: Create the installed scheduled result. Work only within the assignment's exact authorized paths and satisfy its verification suites.";
  const result = projectTaskQuery({ intent, targetPaths: ["src/result.ts"] });
  expect(() => identifySearchQuery(result.query)).not.toThrow();
  expect(result.query).toContain("src/result.ts");
  const korean = projectTaskQuery({
    intent: "성능 검색 캐시 배포 권한 복구 오류 동시 문서 ".repeat(10),
    targetPaths: ["packages/context/src/quality-plan.ts"],
  });
  expect(() => identifySearchQuery(korean.query)).not.toThrow();
  expect(korean.query).toContain("packages/context/src/quality-plan.ts");
});
it("preserves admitted identifiers exactly and never emits a partial long path", () => {
  const path = `src/${"identifier".repeat(50)}.ts`;
  const result = projectTaskQuery({ intent: "Repair ADR-0501", targetPaths: [path] });
  expect(result.query).toContain("ADR-0501");
  expect(result.query).not.toContain("src/");
  expect(() =>
    identifySearchQuery(projectTaskQuery({ intent: "ＡＢＣ １２３" }).query),
  ).not.toThrow();
});
it("adds no word that the request, its continuation or its paths did not contain", () => {
  const requests = [
    { intent: "캐시 복구 규칙", continuation: "검색 성능과 배포 권한" },
    { intent: "cache recovery policy", continuation: "search latency and release authority" },
  ];
  for (const request of requests) {
    const targetPaths = ["src/cache.ts"];
    const given = new Set([request.intent, request.continuation, ...targetPaths].flatMap(words));
    expect(words(projectTaskQuery({ ...request, targetPaths }).query)).toEqual([...given]);
  }
});
it("lists the request's words and target paths the bounded query leaves out", () => {
  const kept = Array.from({ length: 31 }, (_, index) => `word${index}`);
  const longPath = `src/${"identifier".repeat(50)}.ts`;
  const result = projectTaskQuery({
    intent: [...kept, "docs/a-long-name.md", "last", "word0"].join(" "),
    continuation: "context for a short request",
    targetPaths: [longPath],
  });
  expect(result.query).toBe(kept.join(" "));
  expect(result.omittedWords).toEqual(["docs/a-long-name.md", "last", longPath]);
  expect(projectTaskQuery({ intent: "캐시 — 복구 규칙" }).omittedWords).toEqual([]);
});
function words(text: string): string[] {
  return text.split(" ");
}
