import { Component, type ReactNode } from "react";

/**
 * Calls `before` in each commit of its children, before React changes the page: the one moment the
 * page still shows what the reader saw. React keeps this moment for class components alone
 * (`getSnapshotBeforeUpdate`); every effect runs after the change.
 */
export class BeforeCommit extends Component<{ before: () => void; children: ReactNode }> {
  override getSnapshotBeforeUpdate(): null {
    this.props.before();
    return null;
  }

  // React calls `getSnapshotBeforeUpdate` only on a component that also has this method.
  override componentDidUpdate(): void {}

  override render(): ReactNode {
    return this.props.children;
  }
}
