import type { ApplicationResults } from "@lervo/session-host-contract";

/** Each project's team as the core listed it last, by project. */
export type Teams = Readonly<Record<string, ApplicationResults["agents.list"]>>;

/**
 * The teams kept from the last launch, so a launch whose agents come late shows the team where it
 * rests instead of opening it above the conversations (ADE motion, "Launch").
 */
export interface TeamCache {
  /** The kept teams; none when nothing is kept or it cannot be read. */
  load(): Teams;
  /** Keeps the teams for the next launch; a refused write keeps the previous ones. */
  save(teams: Teams): void;
}
