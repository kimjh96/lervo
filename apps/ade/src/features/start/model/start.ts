// Starting work. It loads as a chunk of its own (`starting.ts`).
import {
  type ApplicationCommands,
  type AttachedFile,
  type Drafts,
  failureCode,
  type PreparedImage,
  RequestFailure,
} from "../../../ports";
import {
  giveFirstTurn,
  goesToLead,
  keepJoiningImages,
  type LentImages,
  outgoingMarks,
  remember,
  sentImages,
  withAttachedFiles,
} from "../../conversation/model";
import { reloadWorkspaces, useWorkspaceStore } from "../../workspaces/model";
import { holdStart } from "./hold-start";
import { type StartDraft, useStartStore } from "./store";
import { HIRE_PRODUCT_OWNER, PRODUCT_OWNER_ROLE, refreshProjectAgents } from "../../agents/model";

let starts = 0;

/** What a start without stored images keeps of them. */
const nothingLent: LentImages = { kept: [], stored: Promise.resolve(true), unread: false };

/**
 * The participants with the proposed Product Owner hired in its place (ADR-0646); it then appears
 * in the sidebar, whose list keeps its own failure. A hire that fails drops it and starts the work
 * with the others, or without an agent, rather than holding it, and keeps the core's code so the
 * conversation says what the work started without.
 */
async function withHiredOwner(
  commands: ApplicationCommands,
  projectId: string,
  chosen: readonly string[],
): Promise<{ participants: string[]; hireFailure: string | null }> {
  let hired: string | null = null;
  let hireFailure: string | null = null;
  try {
    ({
      agent: { agentId: hired },
    } = await commands.run("agent.hire", { projectId, role: PRODUCT_OWNER_ROLE }));
  } catch (failure) {
    hireFailure = failureCode(failure);
  }
  if (hired !== null) void refreshProjectAgents(commands, projectId);
  const participants = chosen.flatMap((id) =>
    id !== HIRE_PRODUCT_OWNER ? [id] : hired === null ? [] : [hired],
  );
  return { participants, hireFailure };
}

/**
 * Starts work: Lervo creates the worktree, branch, and workstream, and the session host launches
 * the agent with the instruction. The pending workspace shows at once, while the core works, and
 * the new workspace takes its place when it exists, with the core's notice when it started without
 * something, such as the upstream it could not fetch. A failure until then returns to the start
 * screen with the instruction, its images and files, and the failure's code and stage, unchanged.
 * Once the work exists it opens whatever fails after: an agent that did not get the instruction is
 * its conversation's to say, stored in `drafts` until each has it. What was sent is stored there too
 * until then, its images at `lent`, for an app that ends meanwhile (`bringBackStarts`). Files go as
 * their paths at the end of the instruction. An instruction with images that may bring other agents
 * in fails before anything starts when the session host would drop them (`joinTakesImages`). Nothing
 * is selected if the user moved on meanwhile.
 */
export async function startWork(
  { commands, drafts }: { readonly commands: ApplicationCommands; readonly drafts: Drafts },
  draft: StartDraft,
  repositoryName: string,
  images: readonly PreparedImage[] = [],
  files: readonly AttachedFile[] = [],
  joinTakesImages = false,
  lent: LentImages = nothingLent,
): Promise<void> {
  starts += 1;
  const id = starts;
  const typed = draft.instruction.trim();
  // First of all, in the press itself, so the app can end at any moment after it.
  const held = holdStart(drafts, { id, words: typed, files, lent });
  const instruction = withAttachedFiles(
    typed,
    files.map((file) => file.path),
  );
  const current = () => useStartStore.getState().pending?.id === id;
  // The card empties in this press too, so no later one finds the instruction there to start again.
  useStartStore.setState({
    pending: {
      id,
      instruction,
      repositoryName,
      participantCount: (draft.participants ?? []).length,
      workspaceId: null,
      baseNotice: null,
      hireFailure: null,
      coordinationFailure: null,
      images: outgoingMarks(`start_${id}`, images),
    },
    draft: { ...draft, instruction: "" },
    error: null,
    returnedImages: [],
    returnedFiles: [],
    returnedHold: null,
  });
  let result: Awaited<ReturnType<typeof commands.run<"workspace.start">>>;
  let lead: string | undefined;
  try {
    // The first message then draws its images from the cache, under the session host's names. Work
    // without images asks the core at once, without waiting a turn.
    if (images.length > 0) await remember(images);
    const routes = useWorkspaceStore.getState().advertisedCommands?.includes("room.route") === true;
    const chosen = draft.participants ?? [];
    // Which agents the first turn mentions is the core's to say, and only once the work exists.
    if (chosen.length > 0 && routes && !goesToLead(instruction))
      keepJoiningImages(images, joinTakesImages);
    // Only a hire waits; work with chosen agents asks the core at once.
    const { participants, hireFailure } = chosen.includes(HIRE_PRODUCT_OWNER)
      ? await withHiredOwner(commands, draft.repository, chosen)
      : { participants: chosen, hireFailure: null };
    if (hireFailure !== null && current())
      useStartStore.setState((store) => ({
        pending: store.pending === null ? null : { ...store.pending, hireFailure },
      }));
    if (routes) lead = participants[0];
    // The session host takes the images out and sends them with the first message.
    result = await commands.run("workspace.start", {
      instruction,
      repository: draft.repository,
      ...(draft.provider === "" ? {} : { provider: draft.provider }),
      ...(participants.length === 0 ? {} : { participants }),
      ...(images.length === 0 ? {} : { images: sentImages(images) }),
    });
  } catch (failure) {
    const stage = failure instanceof RequestFailure ? failure.parameters.stage : undefined;
    if (current())
      useStartStore.setState((store) => ({
        pending: null,
        draft: { ...store.draft, instruction: typed },
        returnedImages: images,
        returnedFiles: files,
        returnedHold: held,
        error: {
          code: startFailureCode(failure),
          stage: typeof stage === "string" ? stage : null,
        },
      }));
    return;
  }
  const { workspaceId } = result;
  const notice = result.base?.notice ?? null;
  const baseNotice =
    notice === null ? null : { code: notice, upstream: result.base?.upstream ?? null };
  const coordination = result.coordination;
  const coordinationFailure =
    coordination?.status === "unavailable"
      ? (coordination.cause ?? coordination.code ?? coordination.status)
      : null;
  if (current())
    useStartStore.setState((store) => ({
      pending:
        store.pending === null
          ? null
          : { ...store.pending, workspaceId, baseNotice, coordinationFailure },
    }));
  // The first turn reaches the agents it mentions, as every turn of the owner's does. From here on
  // the work exists, so nothing returns to the start screen, where sending would start it twice.
  if (lead !== undefined)
    await giveFirstTurn({
      commands,
      drafts,
      workspaceId,
      leadAgentId: lead,
      text: instruction,
      images,
      lent,
      taken: held.release,
    });
  held.forget();
  // The list shows a load that failed, and the pending workspace stays until one names the work.
  await reloadWorkspaces(commands).catch(() => undefined);
  if (workspaceId !== null && current()) useWorkspaceStore.getState().select(workspaceId);
}

/** The core's code for a start it refused, else the session host's own code. */
function startFailureCode(failure: unknown): string {
  if (!(failure instanceof RequestFailure)) return "workspace_start_failed";
  const core = failure.parameters.coreCode;
  return typeof core === "string" ? core : failure.code;
}
