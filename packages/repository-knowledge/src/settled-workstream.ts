import { withKnowledgeSourceWrite } from "./knowledge-source-gate.js";
import { inspectKnowledgeMaterializationOwner } from "./materialization-owner.js";
import { RepositoryKnowledgeError } from "./types.js";
import { readCurrentWorkstreamState } from "./workstream.js";

type CurrentWorkstreamState = Awaited<ReturnType<typeof readCurrentWorkstreamState>>;

/**
 * Runs `operation` with the checkout's current workstream while no start or update of it is
 * part-way. Both write the file before their event and undo it when the event fails, so outside
 * this gate a file without an event may still be either. Answers `unsettled`, without running
 * `operation`, while another write holds the checkout or a cut-off one waits for its recovery.
 */
export async function withSettledCurrentWorkstream(
  repositoryRoot: string,
  operation: (state: CurrentWorkstreamState) => Promise<void>,
): Promise<"settled" | "unsettled"> {
  try {
    return await withKnowledgeSourceWrite(repositoryRoot, async () => {
      if ((await inspectKnowledgeMaterializationOwner({ repositoryRoot })) !== "none")
        return "unsettled";
      await operation(await readCurrentWorkstreamState(repositoryRoot));
      return "settled";
    });
  } catch (error) {
    if (
      error instanceof RepositoryKnowledgeError &&
      error.code === "knowledge_materialization_busy"
    )
      return "unsettled";
    throw error;
  }
}
