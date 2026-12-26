// The sessions and agents one repository's calls ask about at a look (pli_f3c31bcc). Each pending call
// read its session's launch record, its agent's room start, and its session's offers from their
// files again. A call held back stays due, so 116 calls of 8 repositories read 53 MB at every look,
// most of it one file. Each is now read once for the calls of one repository, and the next part of
// the look reads it again.
import { partyKey, type WorkAgent } from "@lervo/repository-knowledge";

import { ReadOnce } from "./work-look-once.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import type { OfferedCalls } from "./work-turn-offers.js";

const NONE_OFFERED: OfferedCalls = { has: () => false };

/** What the calls of one repository read about sessions, each once. */
export class LookSessions {
  private readonly digests: ReadOnce<string, string | null>;
  private readonly offered: ReadOnce<string, OfferedCalls>;
  /** By the agent's conversation. */
  private readonly openings = new Map<string, ReadOnce<null, string | null>>();

  constructor(private readonly ports: Pick<WorkRoomPorts, "sessionDigest" | "opening" | "offers">) {
    this.digests = new ReadOnce((sessionId) => ports.sessionDigest(sessionId));
    this.offered = new ReadOnce(async (digest) => (await ports.offers?.of(digest)) ?? NONE_OFFERED);
  }

  /** The digest the records name the session by; null when no launch record names the session. */
  sessionDigest(sessionId: string): Promise<string | null> {
    return this.digests.of(sessionId);
  }

  /** The text of the conversation the agent is opening, or null. */
  opening(agent: WorkAgent): Promise<string | null> {
    const key = partyKey(agent);
    const known =
      this.openings.get(key) ??
      new ReadOnce(() => this.ports.opening(agent.workspaceId, agent.agentId));
    this.openings.set(key, known);
    return known.of(null);
  }

  /** The calls offered to the session before this look. */
  offers(digest: string): Promise<OfferedCalls> {
    return this.offered.of(digest);
  }
}
