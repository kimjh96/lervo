import type { ShellMessage } from "../src/platform/session-host";

/**
 * What the shell says once a connection's handshake is done, which makes the client connected. A
 * test's transport sends it as it connects, as the shell does before any host message.
 */
export const reachedHost: ShellMessage = {
  kind: "host.identified",
  hostVersion: "0.27.12",
  appVersion: "0.27.12",
  hostBuild: "",
  replaceable: true,
};
