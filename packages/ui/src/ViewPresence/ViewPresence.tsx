import { Component, createRef, type ReactNode } from "react";
import { motion } from "@lervo/design-tokens";

import { afterMotion, Arriving, motionsOf } from "../motion";
import { copyOf, type Ghost, holdViews, leave, place, restartLeavingOf } from "./ghost";
import styles from "./ViewPresence.module.css";
import { Stand, type ViewStand } from "./view-stand";

/**
 * What a box that fills its view and only places what it holds spreads on itself: it draws nothing,
 * so what it holds fades in its stead, each part as a picture of its own size and not of the whole
 * main area (ADE motion, "Changing views"; pli_6a41303f). The stylesheet reads the mark.
 */
export const viewParts = { "data-view-parts": "" } as const;
interface Props {
  view: string;
  /**
   * Whether the first view fades in as it mounts, part by part as a later one does, but in place.
   * Without it the first view is there at once, or fades with the content around it.
   */
  firstArrives?: boolean;
  /**
   * What shows in place of both views once a new one has waited for `motion.waitMs`, such as a line
   * that names the wait. Without it the new view shows then, as it is.
   */
  waiting?: ReactNode;
  children: ReactNode;
}

/** Which view arrives: the first, whose glass fades in, or a later one. The marks `data-enter` takes. */
type Arrival = "first" | "changed";

/**
 * Where the view shown last stands: `mounts` until the first view's first commit, `changes` until a
 * later one's, which is never painted, `waits` unseen while a place in it has nothing to show
 * (`useViewWait`), and `shows` from its arrival on.
 */
type Stage = "mounts" | "changes" | "waits" | "shows";

const unseen = (stage: Stage) => stage === "changes" || stage === "waits";

interface State {
  readonly view: string;
  readonly stage: Stage;
  /**
   * How the view arrives, while its arrival has not ended. The mark comes off when the arrival ends,
   * so the rules that find the view's glass stop matching while it streams.
   */
  readonly arriving: Arrival | null;
  /** Whether what names the wait shows, in place of both views (`Props.waiting`). */
  readonly names: boolean;
  readonly ghosts: readonly Ghost[];
}

/**
 * What a commit takes off the screen: a view that another replaced, with its copy, or none of one
 * that never showed; or what named the wait, as the view it stood for arrives.
 */
interface Left {
  readonly kind: "view" | "wait";
  readonly ghost: Ghost | null;
}

/**
 * The main area's views (ADE motion, "Changing views"). When `view` changes, the old view fades out
 * over `motion.duration.leave` as a still copy of how it last looked, from the opacity on screen,
 * while the new view fades in over `motion.duration.enter`: the two cross on one clock, so their
 * opacities add up to 1 and the place is never empty (rule 3). A new view whose content is still
 * read (`useViewWait`) waits unseen while the copy stands whole, and the two cross once it has
 * something to show. After `motion.waitMs` the copy leaves as `waiting`, which names the wait, comes
 * in its place, and the new view arrives as that leaves: one screen shows at a time, each settled
 * before it does. A view that had not shown yet leaves no copy, so it never shows (rule 1), what
 * stood before it stands on, and the wait counts from the first change. Neither view fades as a whole, since WebKit draws no backdrop blur inside a fading layer: what holds no glass
 * fades, glass in one view arrives and leaves as a floating surface, and glass both views show in one
 * place stays while only its content changes. The copy is inert
 * markup, not React: the old view unmounts at once, so its sessions close as before, and data it
 * loses, such as a removed workspace, never empties it while it stands or fades. The first view fades
 * in as it mounts only when `firstArrives` says so. A box marked with `viewParts` fades by what it
 * holds.
 *
 * It is a class because only `getSnapshotBeforeUpdate` reads the old view's markup after React
 * decides the change and before React removes it.
 */
export class ViewPresence extends Component<Props, State> {
  // Whether the content around the views arrives, so a view that mounts with it does not fade again.
  static override contextType = Arriving;
  declare context: boolean;
  override state: State = {
    view: this.props.view,
    stage: "mounts",
    arriving: this.props.firstArrives === true ? "first" : null,
    names: false,
    ghosts: [],
  };
  private readonly current = createRef<HTMLDivElement>();
  private readonly named = createRef<HTMLDivElement>();
  private mounted = false;
  /** The places in the view that have nothing to show yet. */
  private readonly waiting = new Set<object>();
  private limit: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.view === state.view
      ? null
      : { view: props.view, stage: "changes", arriving: null };
  }

  override getSnapshotBeforeUpdate(previous: Props, before: State): Left | null {
    const { names, stage } = this.state;
    const left = this.leftBy(previous, before);
    // What still leaves starts again in the commit that shows what follows it, not as that is asked
    // for: a frame can paint between the two, and the copies were that far ahead (pli_73f36a21). It
    // does so before this commit has a copy leave for the first time, which starts on its own.
    if (names ? !before.names : stage === "shows" && unseen(before.stage))
      restartLeavingOf(this.current.current?.parentElement ?? null);
    return left;
  }

  /** Copies what this commit takes off the screen, with every view held as it last showed. */
  private leftBy(previous: Props, before: State): Left | null {
    const replaced = previous.view !== this.props.view;
    const ended = before.names && !this.state.names;
    if (!replaced && !ended) return null;
    if (!ended && unseen(before.stage)) return { kind: "view", ghost: null };
    const layer = ended ? this.named.current : this.current.current;
    if (layer === null) return null;
    holdViews(layer.parentElement);
    return { kind: replaced ? "view" : "wait", ghost: copyOf(layer) };
  }

  override componentDidMount(): void {
    this.mounted = true;
    this.setState({ stage: "shows" });
    if (this.state.arriving !== null) this.endArrival();
  }

  override componentDidUpdate(_previous: Props, before: State, left: Left | null): void {
    const { stage } = this.state;
    if (left?.kind === "view") this.changed(left.ghost);
    // Asked in a commit after the change's own: by then the new view has begun to open what it
    // shows, so a place that waits has said so.
    else if (unseen(stage) && this.waiting.size === 0) this.cross();
    else if (stage === "changes") this.setState({ stage: "waits" });
    else if (stage === "shows" && unseen(before.stage)) this.endArrival();
    // What named the wait leaves as a copy, with the copies that still left as it came.
    if (left?.kind === "wait") this.stands(left.ghost);
  }

  /**
   * Puts the old view's copy over the new view, and gives the wait its limit. A view passed over
   * unseen has no copy and leaves the limit of the change before it: the two are one wait.
   */
  private changed(ghost: Ghost | null): void {
    if (ghost !== null) {
      clearTimeout(this.limit);
      this.limit = setTimeout(this.name, motion.waitMs);
    }
    this.stands(ghost);
  }

  /** Ends the old view's stand: it leaves as what names the wait comes, on the same clock. */
  private readonly name = (): void => {
    if (!this.mounted || !unseen(this.state.stage)) return;
    if (this.props.waiting === undefined) {
      this.cross();
      return;
    }
    this.setState({ names: true });
  };

  /** Starts the crossing: what stands leaves as the new view arrives, on the same clock. */
  private readonly cross = (): void => {
    clearTimeout(this.limit);
    if (!this.mounted || !unseen(this.state.stage)) return;
    this.setState({ stage: "shows", arriving: "changed", names: false });
  };

  private stands(ghost: Ghost | null): void {
    this.setState((state) => ({
      ghosts: ghost === null ? state.ghosts : [...state.ghosts, ghost],
    }));
  }

  private readonly wait = (): (() => void) => {
    const place = {};
    this.waiting.add(place);
    return () => {
      this.waiting.delete(place);
      // Looked at after this commit, in which another place may begin to wait in its stead.
      if (this.mounted && unseen(this.state.stage)) this.forceUpdate();
    };
  };

  /** What the places of the view are given; one of each, so a place hears only a change. */
  private readonly stand: Readonly<Record<"unseen" | "arrives" | "shows", ViewStand>> = {
    unseen: { wait: this.wait, begun: false, seen: false },
    arrives: { wait: this.wait, begun: false, seen: true },
    shows: { wait: this.wait, begun: true, seen: true },
  };

  /** Takes the view's mark off once its arrival has ended. */
  private endArrival(): void {
    const layer = this.current.current;
    // The view's arrival ends with its own fade, so its marks come off: a view left marked as
    // arriving replayed its arrival on every part that joined it later, and read as never shown when
    // the next view came (Orin, pli_c222a814).
    const { view } = this.state;
    afterMotion(layer === null ? [] : motionsOf(layer, { subtree: true }), () => {
      if (this.mounted) this.setState((state) => (state.view === view ? { arriving: null } : null));
    });
  }

  /** Drops a copy whose leaving has ended, unless the views unmounted first. */
  private gone(ghost: Ghost): void {
    if (this.mounted)
      this.setState((state) => ({ ghosts: state.ghosts.filter((item) => item !== ghost) }));
  }

  override componentWillUnmount(): void {
    this.mounted = false;
    clearTimeout(this.limit);
  }

  /** The copy's layer: it stands whole while the new view waits, and leaves as what follows comes. */
  private readonly ghostLayer = (ghost: Ghost) => (layer: HTMLDivElement | null) => {
    if (layer === null) return;
    place(layer, ghost);
    const { names, stage } = this.state;
    if (stage !== "shows" && !names) return;
    // Glass goes on as the arriving view's; what names a wait has none to go on as.
    leave(layer, ghost, names ? null : this.current.current, () => this.gone(ghost));
  };

  private get standing(): "unseen" | "arrives" | "shows" {
    if (unseen(this.state.stage)) return "unseen";
    // Content that arrives with a holder around the views fades with that one alone.
    return this.state.stage === "shows" && !this.context ? "shows" : "arrives";
  }

  override render(): ReactNode {
    const { arriving, ghosts, names, stage, view } = this.state;
    return (
      <div className={styles.views} data-views="">
        <div
          key={view}
          ref={this.current}
          className={styles.view}
          data-enter={arriving ?? undefined}
          data-waits={stage === "waits" ? "" : undefined}
        >
          {/* A place that mounts with the arriving view fades on the view's clock alone. */}
          <Arriving.Provider value={this.context || unseen(stage) || arriving !== null}>
            <Stand.Provider value={this.stand[this.standing]}>{this.props.children}</Stand.Provider>
          </Arriving.Provider>
        </div>
        {/* motion: Changing views */}
        {names ? (
          <div ref={this.named} className={styles.view} data-enter="first" data-names-wait="">
            {this.props.waiting}
          </div>
        ) : null}
        {ghosts.map((ghost) => (
          <div
            key={ghost.id}
            ref={this.ghostLayer(ghost)}
            className={styles.view}
            aria-hidden
            inert
          />
        ))}
      </div>
    );
  }
}
