import { Component, createRef, type ReactNode } from "react";
import { motion } from "@lervo/design-tokens";

import { afterMotion, Arriving, motionsOf } from "../motion";
import { copyOf, type Ghost, leave, pauseLeaving, place, restartLeavingOf } from "./ghost";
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
  children: ReactNode;
}

/** How a view arrives: the first in place, a later one with a rise. The marks `data-enter` takes. */
type Arrival = "first" | "changed";

/**
 * Where the view shown last stands: `mounts` until its first commit, `waits` unseen under the old
 * view while a place in it has nothing to show (`useViewWait`), and `shows` from its arrival on.
 */
type Stage = "mounts" | "waits" | "shows";

interface State {
  readonly view: string;
  readonly stage: Stage;
  /**
   * How the view arrives, while its arrival has not ended. The mark comes off when the arrival ends,
   * so the rules that find the view's glass stop matching while it streams.
   */
  readonly arriving: Arrival | null;
  readonly ghosts: readonly Ghost[];
}

/** What a change of view leaves: the old view's copy, or none of a view that never showed. */
interface Left {
  readonly ghost: Ghost | null;
}

/**
 * The main area's views (ADE motion, "Changing views"). When `view` changes, the old view fades out
 * over `motion.duration.leave` as a still copy of how it last looked, from the opacity on screen,
 * while the new view fades in over `motion.duration.enter`: the two cross on one clock, so their
 * opacities add up to 1 and the place is never empty (rule 3). A new view whose content is still
 * read waits unseen while the copy stands whole, and the two cross once it has something to show, or
 * after `motion.waitMs`, when the view says what it waits for (`useViewWait`). A view that had not
 * shown yet leaves no copy, so it never shows (rule 1), and the one before it stands on. Neither view
 * fades as a whole, since WebKit draws no backdrop blur inside a fading layer: what holds no glass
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
    ghosts: [],
  };
  private readonly current = createRef<HTMLDivElement>();
  private mounted = false;
  /** The places in the view that have nothing to show yet. */
  private readonly waiting = new Set<object>();
  private limit: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.view === state.view ? null : { view: props.view, stage: "waits", arriving: null };
  }

  override getSnapshotBeforeUpdate(previous: Props, state: State): Left | null {
    const layer = this.current.current;
    if (previous.view === this.props.view || layer === null) return null;
    return { ghost: state.stage === "waits" ? null : copyOf(layer) };
  }

  override componentDidMount(): void {
    this.mounted = true;
    this.setState({ stage: "shows" });
    if (this.state.arriving !== null) this.endArrival();
  }

  override componentDidUpdate(_previous: Props, before: State, left: Left | null): void {
    if (left !== null) this.changed(left.ghost);
    // Asked in a commit after the change's own: by then the new view has begun to open what it
    // shows, so a place that waits has said so.
    else if (this.state.stage === "waits" && this.waiting.size === 0) this.cross();
    else if (this.state.stage === "shows" && before.stage === "waits") this.endArrival();
  }

  /** Puts the old view's copy over the new view, and gives the wait its limit. */
  private changed(ghost: Ghost | null): void {
    pauseLeaving(this.current.current?.parentElement ?? null);
    clearTimeout(this.limit);
    this.limit = setTimeout(this.cross, motion.waitMs);
    this.setState((state) => ({
      ghosts: ghost === null ? state.ghosts : [...state.ghosts, ghost],
    }));
  }

  /** Starts the crossing: the copies leave as the new view arrives, on the same clock. */
  private readonly cross = (): void => {
    clearTimeout(this.limit);
    if (!this.mounted || this.state.stage !== "waits") return;
    restartLeavingOf(this.current.current?.parentElement ?? null);
    this.setState({ stage: "shows", arriving: "changed" });
  };

  private readonly wait = (): (() => void) => {
    const place = {};
    this.waiting.add(place);
    return () => {
      this.waiting.delete(place);
      // Looked at after this commit, in which another place may begin to wait in its stead.
      if (this.mounted && this.state.stage === "waits") this.forceUpdate();
    };
  };

  /** What the places of the view are given; one of each, so a place hears only a change. */
  private readonly stand: Readonly<Record<"waits" | "shows", ViewStand>> = {
    waits: { wait: this.wait, begun: false },
    shows: { wait: this.wait, begun: true },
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

  /** The copy's layer: it stands whole while the new view waits, and leaves as that one arrives. */
  private readonly ghostLayer = (ghost: Ghost) => (layer: HTMLDivElement | null) => {
    if (layer === null) return;
    place(layer, ghost);
    if (this.state.stage === "shows")
      leave(layer, ghost, this.current.current, () => this.gone(ghost));
  };

  override render(): ReactNode {
    const { arriving, ghosts, stage, view } = this.state;
    // Content that arrives with a holder around the views fades with that one alone.
    const begun = stage === "shows" && !this.context;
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
          <Arriving.Provider value={this.context || stage === "waits" || arriving !== null}>
            <Stand.Provider value={this.stand[begun ? "shows" : "waits"]}>
              {this.props.children}
            </Stand.Provider>
          </Arriving.Provider>
        </div>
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
