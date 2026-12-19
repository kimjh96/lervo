import { describe, expect, it } from "vitest";
import { carriedConvergenceStop, formatRepositoryHealth } from "../src/repository-health-format.js";
import { healthNow, healthyProjection } from "./repository-health-fixture.js";

function stopped() {
  const p = healthyProjection();
  p.measures.convergence.status = "gap";
  p.measures.convergence.value = {
    state: "attention_required",
    reason: "knowledge_verification_failed",
    since: "2026-10-29T12:00:00Z",
    owner: "resident",
    recovery: "next readmission",
    residentState: "attention",
  };
  return p;
}

describe("the convergence stop a prepared context carried (ADR-0852)", () => {
  const observedAt = healthNow.toISOString();

  it("names the stop by its start and reason when the context holds its line", () => {
    const health = stopped();
    const context = formatRepositoryHealth(health, healthNow);
    expect(carriedConvergenceStop(health, observedAt, context)).toEqual({
      since: "2026-10-29T12:00:00Z",
      reason: "knowledge_verification_failed",
    });
  });

  it("names nothing when the line was cut from the context, rendered at another time, or absent", () => {
    const health = stopped();
    const later = new Date(healthNow.getTime() + 3 * 3_600_000);
    expect(
      carriedConvergenceStop(health, observedAt, "Lervo compact terminal context."),
    ).toBeNull();
    expect(
      carriedConvergenceStop(health, observedAt, formatRepositoryHealth(health, later)),
    ).toBeNull();
    const healthy = healthyProjection();
    expect(
      carriedConvergenceStop(healthy, observedAt, formatRepositoryHealth(healthy, healthNow)),
    ).toBeNull();
    expect(carriedConvergenceStop(null, observedAt, "")).toBeNull();
  });
});
