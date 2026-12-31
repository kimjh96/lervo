import {
  defaultProviderCliDetectionPorts,
  detectProviderCliPaths,
  type LoginShellFailure,
} from "./provider-cli-detection.js";

export type ToolEnvironmentDetection = () => ReturnType<typeof detectProviderCliPaths>;

export interface ToolEnvironment {
  environment: NodeJS.ProcessEnv;
  /** Whether a login shell gave the PATH; otherwise it is the service's own. */
  detected: boolean;
  incomplete: LoginShellFailure | null;
}

/**
 * The environment the resident runs the owner's tools in, such as `pnpm` for a verification suite
 * or `gh` for knowledge publication. A service manager starts the resident with a minimal PATH that
 * the service definition deliberately keeps free of provider directories (ADR-0536), so tools
 * installed under Homebrew or a version manager are missing there. The tools get the owner's
 * login-shell PATH, the same lookup provider discovery uses; when that lookup fails, the service
 * PATH stands and `detected` is false. `incomplete` says why the interactive login shell, the only
 * one that names every directory of the owner's terminal (ADR-0762), did not give the PATH.
 */
export async function toolEnvironment(
  detect: ToolEnvironmentDetection = () =>
    detectProviderCliPaths(defaultProviderCliDetectionPorts()),
): Promise<ToolEnvironment> {
  const found = await detect().catch(() => null);
  if (found === null)
    return { environment: process.env, detected: false, incomplete: "login_shell_failed" };
  const incomplete = found.interactiveFailure;
  return found.failure !== null
    ? { environment: process.env, detected: false, incomplete }
    : { environment: { ...process.env, PATH: found.environment.PATH }, detected: true, incomplete };
}

/** How long a PATH the interactive login shell did not give is used before that shell is asked again. */
export const TOOL_ENVIRONMENT_RETRY_MS = 5 * 60_000;

/**
 * The tool environment for a long-lived caller: looked up once and kept after the interactive login
 * shell gave it. Any other answer is used for a pause and then asked for again, so a shell that was
 * briefly too slow does not leave a shorter PATH in place for the resident's lifetime, and a broken
 * one does not cost every call its lookup timeout.
 */
export function rememberedToolEnvironment(
  detect?: ToolEnvironmentDetection,
  now: () => number = Date.now,
): () => Promise<NodeJS.ProcessEnv> {
  let kept: NodeJS.ProcessEnv | null = null;
  let until = 0;
  return async () => {
    if (kept !== null && now() < until) return kept;
    const { environment, incomplete } = await toolEnvironment(detect);
    kept = environment;
    until = incomplete === null ? Number.POSITIVE_INFINITY : now() + TOOL_ENVIRONMENT_RETRY_MS;
    return environment;
  };
}
