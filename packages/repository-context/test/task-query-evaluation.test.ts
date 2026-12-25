import { expect, it } from "vitest";
import { projectTaskQuery } from "@lervo/context";
it("keeps identifiers and target paths, and continues a short request with its objective", () => {
  const projection = projectTaskQuery({
    intent: "ADR-0501 prj_abcdef 캐시",
    targetPaths: ["src/cache.ts"],
  });
  expect(projection.query).toBe("ADR-0501 prj_abcdef 캐시 src/cache.ts");
  expect(projection.providerCalls).toBe(0);
  expect(projectTaskQuery({ intent: "진행해", continuation: "캐시 복구" }).query).toBe(
    "진행해 캐시 복구",
  );
});
