import { openProjectStorage } from "@lervo/project-storage";

let recorded = 0;

/**
 * Appends one event to a checkout's own history, as any Lervo command there would. Each call
 * uses a new event ID, so two checkouts that record separately hold different histories.
 */
export async function recordCheckoutEvent(root: string): Promise<void> {
  const storage = await openProjectStorage(root);
  try {
    recorded += 1;
    const tag = String(recorded).padStart(8, "0");
    storage.events.append({
      schemaVersion: 1,
      eventId: `evt_checkout_history_${tag}`,
      projectId: storage.manifest.projectId,
      runId: `run_checkout_history_${tag}`,
      sessionId: `ses_checkout_history_${tag}`,
      type: "run.requested",
      occurredAt: "2026-11-29T00:00:00.000Z",
      actor: { kind: "user" },
      policyVersion: `sha256:${"a".repeat(64)}`,
      payload: { requestDigest: `sha256:${"b".repeat(64)}`, role: "developer", risk: "low" },
    });
  } finally {
    await storage.close();
  }
}
