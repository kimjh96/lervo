// The reply card's side of the questions harness: a files adapter the driver drops files through,
// an images adapter that prepares them, the drafts a restart finds, the replies the card sent and
// how they are answered, and a stop it counts, so the checks can press the card's button as the
// person would (Orin, pli_c8cb2628).
import type {
  HandingOver,
  ReplyOutcome,
} from "../../src/features/conversation/model/reply-sending";
import { LEAD_LANE } from "../../src/features/conversation/model/questions";
import { NOTHING_QUEUED } from "../../src/features/conversation/model/turns";
import { type Drafts, RequestFailure } from "../../src/ports";
import { draftImages } from "../../src/app/draft-images";
import { localDrafts } from "../../src/platform/storage";
import type { FileDrag } from "../../src/ports/files";

/** The reply card's drag listener, which the driver feeds as Finder would. */
let drags: ((drag: FileDrag) => void) | null = null;

/** The paths the Mac finds nothing at, as after the person moved or deleted them. */
let gone: ReadonlySet<string> = new Set();

/** Files the shell describes and image files it reads, for what the driver drops on the window. */
export const FILES = {
  pasted: () => Promise.resolve([]),
  describe: (paths: readonly string[]) =>
    Promise.resolve(
      paths.map((path) => ({
        path,
        name: path.split("/").at(-1) ?? path,
        size: 84_000,
        directory: false,
        exists: !gone.has(path),
      })),
    ),
  readImage: () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    return new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!), "image/png"));
  },
  reveal: () => undefined,
  watchDrags: (listener: (drag: FileDrag) => void) => {
    drags = listener;
    return () => {
      if (drags === listener) drags = null;
    };
  },
};

const IMAGE_SIDE_PX = 64;

/** Whether an image stays in preparation, as a large one does for a while. */
let preparationHeld = false;

/** Prepares an image as the shell does, to one flat color. */
export const IMAGES = {
  prepare: () => {
    if (preparationHeld) return new Promise<never>(() => undefined);
    const canvas = document.createElement("canvas");
    canvas.width = IMAGE_SIDE_PX;
    canvas.height = IMAGE_SIDE_PX;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "rebeccapurple";
    context.fillRect(0, 0, IMAGE_SIDE_PX, IMAGE_SIDE_PX);
    const data = canvas.toDataURL("image/png").split(",")[1] ?? "";
    return Promise.resolve({
      mediaType: "image/png",
      data,
      width: IMAGE_SIDE_PX,
      height: IMAGE_SIDE_PX,
    });
  },
};

/**
 * The app's own drafts, without the pause in typing that stores them. A restart ends the app at
 * once, so it finds only what `save` stored; a page that loads again stores the rest as it goes.
 */
const storedDrafts = (): Drafts =>
  localDrafts(async () => draftImages(), localStorage, { schedule: () => 0 as never });

let drafts = storedDrafts();
/** The replies whose answer the driver gives, once it holds them. */
let held: { answer: () => void; refuse: (failure: Error) => void }[] | null = null;
/** The agents a reply goes to, the first of which takes it at once; none when the lead takes it. */
let mentioned: readonly string[] = [];
/** What the session host says of a message: it saw none that the driver does not tell of. */
let outcome: ReplyOutcome = "absent";

let stopped = 0;
let stoppable = false;
/** Since when a reply waits for the lead's next step, as while its turn runs. */
let queuedSince = NOTHING_QUEUED;

/** What the reply card sent and how often it stopped the turn, for the driver to read. */
export const replyCard = {
  replies: [] as { text: string; images: number; has: readonly string[] }[],
  /** Takes a reply as the session host does: at once, or as the driver answers it. */
  take: (text: string, images: number, handing: HandingOver) => {
    replyCard.replies.push({ text, images, has: handing.has });
    const [first] = mentioned.filter((agentId) => !handing.has.includes(agentId));
    if (first !== undefined) {
      handing.to(mentioned);
      if (handing.has.length === 0) handing.took(first);
    }
    if (held === null) return Promise.resolve();
    const answers = held;
    return new Promise<void>((answer, refuse) => answers.push({ answer, refuse }));
  },
  /** Leaves each reply without an answer until the driver gives one. */
  hold: (agentIds: readonly string[] = []) => {
    held = [];
    mentioned = agentIds;
  },
  answer: () => held?.shift()?.answer(),
  refuse: (code = "session_ended") => held?.shift()?.refuse(new RequestFailure(code)),
  drafts: () => drafts,
  /** Ends the app and starts it again; the session host then says `next` of a reply on its way. */
  restart: (next: ReplyOutcome) => {
    outcome = next;
    drafts = storedDrafts();
  },
  outcome: () => outcome,
  stops: () => stopped,
  /** The stop the card offers while the lead's turn can be stopped, as while it works. */
  onStop: () =>
    stoppable
      ? () => {
          stopped += 1;
          return Promise.resolve();
        }
      : undefined,
  setStoppable: (can: boolean) => {
    stoppable = can;
    queuedSince = can ? new Map([[LEAD_LANE, Date.now()]]) : NOTHING_QUEUED;
  },
  queuedSince: () => queuedSince,
  /** Moves the files at `paths` away. */
  moveAway: (paths: readonly string[]) => {
    gone = new Set(paths);
  },
  /** Keeps every image added from now on in preparation. */
  holdPreparation: () => {
    preparationHeld = true;
  },
  /** Drops files on the window, as Finder would. */
  drop: (paths: readonly string[]) => drags?.({ kind: "drop", paths }),
};
