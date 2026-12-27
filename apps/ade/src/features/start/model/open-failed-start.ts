import type { Drafts, ProjectMemory } from "../../../ports";
import { joinedWords } from "../../conversation/model";
import { selectProject } from "../../projects/model";
import { useWorkspaceStore } from "../../workspaces/model";
import { storedFailures } from "./failed-starts";
import { holds, START_CARD, warnsOfWork } from "./held-start";
import { useStartStore } from "./store";

/**
 * Opens the start card, in the failed start's project, with everything the start held and why it
 * failed. What the card holds stays after it, and then the card's participants and provider do too.
 * A card that says its work may already exist goes on saying so, because the refusal's code has
 * been read in the line that was pressed, and nothing else says the other.
 * Nothing is sent. One that comes while the card still takes another does nothing.
 */
export function openFailedStart(
  { drafts, memory }: { readonly drafts: Drafts; readonly memory: ProjectMemory },
  id: string,
): void {
  const { draft, error, failures, returnedHold } = useStartStore.getState();
  const listed = failures ?? storedFailures(drafts);
  const failed = listed.find((other) => other.id === id);
  if (failed === undefined || returnedHold !== null) return;
  const { newWork, repositories } = useWorkspaceStore.getState();
  // A project removed since leaves the switcher where it is.
  if (repositories.some(({ projectId }) => projectId === failed.draft.repository))
    selectProject(memory, failed.draft.repository);
  const chosen = draft.instruction !== "" || holds(drafts, START_CARD) ? draft : failed.draft;
  useStartStore.setState({
    failures: listed.filter((other) => other !== failed),
    draft: {
      ...chosen,
      repository: draft.repository,
      instruction: joinedWords([failed.draft.instruction, draft.instruction]),
    },
    error: warnsOfWork(error) && !warnsOfWork(failed.failure) ? error : failed.failure,
    returnedImages: failed.images,
    returnedFiles: failed.files,
    returnedHold: failed.hold,
  });
  newWork();
}
