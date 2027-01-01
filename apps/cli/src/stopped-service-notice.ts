// ADR-1210: tells one agent at a time that a service Lervo keeps running is off. Its state is one
// small private file of the host, so agents of every project share it and one of them is told.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { messageText } from "@lervo/message-catalog";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

import {
  HOST_FOLLOW_LAUNCHD_LABEL,
  HOST_FOLLOW_SYSTEMD_UNIT,
} from "./host-follow-service-identity.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import { KEPT_SERVICES, type KeptService } from "./stopped-services.js";

const MINUTE = 60_000;
/** How long a service is off before an agent is told; its manager starts it again in seconds. */
const SETTLING_MS = 5 * MINUTE;
/** How long a hold stands before its text was shown; longer than a provider waits for a hook. */
const SHOWING_MS = 2 * MINUTE;
/** How long the first agent that was told has for it, and the most any later one has. */
const FIRST_HOLD_MS = 60 * MINUTE;
const LONGEST_HOLD_MS = 24 * 60 * MINUTE;

interface StoppedService {
  service: KeptService;
  /** When a look first found it off. */
  seenAt: string;
  /** How many agents were told since. */
  told: number;
  /** Until when no other agent is told; null before the first. */
  heldUntil: string | null;
}

export interface StoppedServiceNotice {
  readonly text: string;
  /** Gives the agent its time, once the answer that carried the text is out. */
  shown(): Promise<void>;
}

const SERVICE_NAMES: Record<KeptService, { said: string; label: string; unit: string }> = {
  "knowledge-host": {
    said: "knowledge",
    label: "com.lervo.knowledge.host",
    unit: "lervo-knowledge-host.service",
  },
  "host-follow": {
    said: "follower",
    label: HOST_FOLLOW_LAUNCHD_LABEL,
    unit: HOST_FOLLOW_SYSTEMD_UNIT,
  },
};

const startCommand = (service: KeptService, platform: NodeJS.Platform): string =>
  platform === "darwin"
    ? `launchctl kickstart gui/$(id -u)/${SERVICE_NAMES[service].label}`
    : `systemctl --user start ${SERVICE_NAMES[service].unit}`;

export const stoppedServiceStatePath = (environment: NodeJS.ProcessEnv): string =>
  resolve(dirname(defaultRepositoryRegistryPath(environment)), "stopped-services.json");

/** What earlier looks found; empty when nothing was written, or what was does not read. */
async function readState(path: string): Promise<StoppedService[]> {
  const value: unknown = await readFile(path, "utf8")
    .then(JSON.parse)
    .catch(() => null);
  const services = (value as { services?: unknown } | null)?.services;
  if (!Array.isArray(services)) return [];
  return (services as Partial<StoppedService>[]).filter(
    (item): item is StoppedService =>
      KEPT_SERVICES.includes(item.service as KeptService) &&
      Number.isFinite(Date.parse(item.seenAt ?? "")) &&
      Number.isSafeInteger(item.told) &&
      (item.heldUntil === null || Number.isFinite(Date.parse(item.heldUntil ?? ""))),
  );
}

async function changeState(
  path: string,
  change: (services: readonly StoppedService[]) => StoppedService[],
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await withPrivateFileLock(path, async () => {
    const services = change(await readState(path));
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, services })}\n`, {
      mode: 0o600,
    });
    await rename(temporary, path);
  });
}

const later = (now: Date, milliseconds: number) =>
  new Date(now.getTime() + milliseconds).toISOString();

const isDue = (item: StoppedService, now: Date): boolean =>
  now.getTime() - Date.parse(item.seenAt) >= SETTLING_MS &&
  (item.heldUntil === null || Date.parse(item.heldUntil) <= now.getTime());

const holdOf = ({ told }: StoppedService): number =>
  Math.min(LONGEST_HOLD_MS, FIRST_HOLD_MS * 2 ** told);

/**
 * What this agent is told of the services in `stopped`; null for nothing, as while another agent
 * has it. A service that runs again is forgotten.
 */
export async function stoppedServiceNotice(input: {
  readonly stopped: readonly KeptService[];
  readonly path: string;
  readonly platform: NodeJS.Platform;
  readonly now: Date;
}): Promise<StoppedServiceNotice | null> {
  const { stopped, path, platform, now } = input;
  const known = await readState(path);
  const isKnown = stopped.every((service) => known.some((item) => item.service === service));
  if (isKnown && known.length === stopped.length && !known.some((item) => isDue(item, now)))
    return null;
  let due: StoppedService[] = [];
  await changeState(path, (services) => {
    const current = stopped.map(
      (service) =>
        services.find((item) => item.service === service) ?? {
          ...{ service, seenAt: now.toISOString(), told: 0, heldUntil: null },
        },
    );
    due = current.filter((item) => isDue(item, now));
    return current.map((item) =>
      due.includes(item) ? { ...item, heldUntil: later(now, SHOWING_MS) } : item,
    );
  });
  if (due.length === 0) return null;
  return {
    text: due
      .map((item) =>
        messageText("service.stopped", {
          service: SERVICE_NAMES[item.service].said,
          seenAt: item.seenAt,
          command: startCommand(item.service, platform),
          hours: holdOf(item) / (60 * MINUTE),
        }),
      )
      .join("\n"),
    shown: () =>
      changeState(path, (services) =>
        services.map((item) =>
          due.some(({ service }) => service === item.service)
            ? { ...item, told: item.told + 1, heldUntil: later(now, holdOf(item)) }
            : item,
        ),
      ),
  };
}
