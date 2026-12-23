import { expect, it } from "vitest";

import {
  carriedConvergenceStop,
  formatRepositoryHealth,
  MAXIMUM_HEALTH_SECTION_BYTES,
} from "../src/repository-health-format.js";
import { validHealthProjection } from "../src/repository-health-validation.js";
import { healthNow, healthyProjection } from "./repository-health-fixture.js";

type Output = { stderr: string | null; stdout: string | null };

/** The stop and the debt one installed repository had when its cause was not shown. */
function stopped(failureOutput?: Output) {
  const p = healthyProjection();
  p.measures.convergence.status = "gap";
  p.measures.convergence.value = {
    state: "attention_required",
    reason: "knowledge_verification_failed",
    since: "2026-10-30T22:00:00Z",
    owner: "resident",
    recovery:
      "fix verification command prepare-isolated-dependencies (failed exit 1 after 59ms); it reruns after a source or Lervo change (lervo knowledge convergence status)",
    residentState: "attention",
    ...(failureOutput === undefined ? {} : { failureOutput }),
  };
  p.measures.lervoDebt.status = "gap";
  p.measures.lervoDebt.value = {
    ...p.measures.lervoDebt.value!,
    count: 1,
    oldestSince: "2026-10-16T02:00:00Z",
    oldestAgeMilliseconds: 15 * 86_400_000,
    topReason: "knowledge_publication_local_base_held",
    sources: [
      {
        source: "knowledge_publication",
        count: 1,
        oldestSince: "2026-10-16T02:00:00Z",
        reason: "knowledge_publication_local_base_held",
      },
    ],
  };
  return p;
}

const lines = (output?: Output) => formatRepositoryHealth(stopped(output), healthNow).split("\n");
const error = "Error: Bun 1.3.3 is unavailable for isolated verification. | Node.js v26.5.1";

it("shows what the failed command printed right below the stop, inside the bound (ADR-0921)", () => {
  const shown = lines({ stderr: error, stdout: "" });
  expect(shown[0]).toContain("fix verification command prepare-isolated-dependencies");
  expect(shown[1]).toBe(`Lervo health: that command's stderr ends: ${error}`);
  // The debt no longer fits; it is counted, never dropped in silence.
  expect(shown.at(-1)).toBe("Lervo health: omitted 1; lervo application attention --json.");
  expect(Buffer.byteLength(shown.join("\n"))).toBeLessThanOrEqual(MAXIMUM_HEALTH_SECTION_BYTES);
});

it("shows each stream apart, and tells silence from output it could not read", () => {
  expect(lines({ stderr: "warning", stdout: "1 problem" }).slice(1, 3)).toEqual([
    "Lervo health: that command's stderr ends: warning",
    "Lervo health: that command's stdout ends: 1 problem",
  ]);
  expect(lines({ stderr: "", stdout: "" })[1]).toBe("Lervo health: that command printed nothing.");
  expect(lines({ stderr: null, stdout: "" })[1]).toBe(
    "Lervo health: that command's stderr could not be read.",
  );
});

it("leaves a stop that carries no output below the debt line", () => {
  expect(lines()[0]).toContain("Lervo debt (no owner action): 1 held");
  expect(lines()[1]).toContain("fix verification command prepare-isolated-dependencies");
});

it("keeps the stop line when an excerpt does not fit", () => {
  const health = stopped({ stderr: "가".repeat(120), stdout: "" });
  const text = formatRepositoryHealth(health, healthNow);
  expect(text).not.toContain("stderr ends");
  expect(text).toContain("omitted 2");
  expect(carriedConvergenceStop(health, healthNow.toISOString(), text)).not.toBeNull();
});

it("accepts a stored projection with or without the output and refuses another shape", () => {
  expect(validHealthProjection(stopped())).toBe(true);
  expect(validHealthProjection(stopped({ stderr: null, stdout: "" }))).toBe(true);
  expect(validHealthProjection(stopped({ stderr: 1, stdout: "" } as never))).toBe(false);
  expect(validHealthProjection(stopped("text" as never))).toBe(false);
});
