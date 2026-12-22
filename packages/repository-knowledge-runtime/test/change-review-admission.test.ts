import { beforeEach, expect, it, vi } from "vitest";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";

const ports = vi.hoisted(() => ({ select: vi.fn(), state: vi.fn() }));
vi.mock("../src/background-provider.js", () => ({ admittedBackgroundContext: ports.select }));
vi.mock("../src/provider-admission.js", () => ({ knowledgeProviderAdmissionState: ports.state }));
const { changeReviewDeferred } = await import("../src/change-review-admission.js");

const context = (live: boolean) =>
  ({
    provider: "claude",
    admissionDirectory: "/admission",
    liveWorkPending: async () => live,
  }) as unknown as ConvergenceRuntimeContext;
const refusal = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
  ports.select.mockReset().mockResolvedValue({ provider: "codex" });
  ports.state.mockReset().mockResolvedValue({ paused: false, activeCalls: 0 });
});

it.each([
  "provider_not_admitted",
  "knowledge_provider_paused",
  "knowledge_capacity_unavailable",
  "knowledge_foreground_yield",
  "knowledge_authority_unavailable",
])("leaves change reviews queued when provider selection refuses with %s", async (code) => {
  ports.select.mockRejectedValue(refusal(code));
  await expect(changeReviewDeferred(context(false))).resolves.toBe(true);
  expect(ports.state).not.toHaveBeenCalled();
});

it("propagates a failure that is no refusal", async () => {
  const failure = refusal("EIO");
  ports.select.mockRejectedValue(failure);
  await expect(changeReviewDeferred(context(false))).rejects.toBe(failure);
});

it.each([
  { paused: false, activeCalls: 0, live: true, deferred: false },
  { paused: false, activeCalls: 1, live: false, deferred: false },
  { paused: false, activeCalls: 1, live: true, deferred: true },
  { paused: false, activeCalls: 2, live: false, deferred: true },
  { paused: true, activeCalls: 0, live: false, deferred: true },
])(
  "asks the selected provider's admission: paused $paused, $activeCalls active, turn running $live",
  async ({ live, deferred, ...state }) => {
    ports.state.mockResolvedValue(state);
    await expect(changeReviewDeferred(context(live))).resolves.toBe(deferred);
    expect(ports.state).toHaveBeenCalledWith({ provider: "codex", directory: "/admission" });
  },
);
