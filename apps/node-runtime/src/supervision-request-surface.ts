import type { ArtifactStore, EventStore } from "@lervo/storage-contract";

import { readSupervisionJsonArtifact } from "./supervision-artifact-json.js";
import { NodeSupervisionError } from "./supervision-authority.js";
import { BoundSupervisionRequestPresence } from "./supervision-request-presence.js";
import type { NodeSupervisionBinding } from "./supervision-authority.js";

/**
 * ADR-0673: a supervision whose bound request came from a removed surface is held before any
 * lease-side recovery, pending delivery, reasoning, or effect. Only `local` requests still have a
 * surface. The request artifact is immutable, so each bound request event is read once.
 */
export class BoundSupervisionRequestSurface {
  private checked: { eventId: string; source: unknown } | null = null;

  constructor(
    private readonly input: {
      presence: BoundSupervisionRequestPresence;
      artifacts: ArtifactStore;
    },
  ) {}

  async assert(): Promise<void> {
    const event = this.input.presence.find();
    if (event === null) return;
    if (this.checked?.eventId !== event.eventId) {
      const artifact = await readSupervisionJsonArtifact(
        this.input.artifacts,
        String(event.payload.requestArtifactHash),
      );
      const source =
        typeof artifact === "object" && artifact !== null
          ? (artifact as { source?: unknown }).source
          : undefined;
      this.checked = { eventId: event.eventId, source };
    }
    if (this.checked.source !== "local")
      throw new NodeSupervisionError("supervision_request_surface_removed");
  }
}

/**
 * The checks a supervision runs before any lease-side work: a required bound request must exist,
 * and a bound request must come from a surface that still exists (ADR-0673).
 */
export function boundSupervisionRequestGate(input: {
  required: boolean;
  storage: {
    events: Pick<EventStore, "get" | "latest" | "list">;
    artifacts: ArtifactStore;
    manifest: { projectId: string };
  };
  binding: NodeSupervisionBinding;
}): () => Promise<void> {
  const presence = new BoundSupervisionRequestPresence({
    events: input.storage.events,
    projectId: input.storage.manifest.projectId,
    binding: input.binding,
  });
  const surface = new BoundSupervisionRequestSurface({
    presence,
    artifacts: input.storage.artifacts,
  });
  return async () => {
    if (input.required) presence.assert();
    await surface.assert();
  };
}
