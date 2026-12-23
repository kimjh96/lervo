import type { ShellMessage } from "../src/platform/session-host";

/**
 * What the shell says once a connection's handshake is done; the client holds what it sends until
 * then. A test's transport says it as it connects.
 */
export const reachedHost: ShellMessage = {
  kind: "host.identified",
  hostVersion: "0.27.12",
  appVersion: "0.27.12",
  hostBuild: "",
  replaceable: true,
};
