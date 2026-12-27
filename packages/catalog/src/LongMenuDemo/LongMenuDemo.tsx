import { useState, useRef } from "react";
import { Button, PopoverMenu } from "@lervo/ui";

const TEAM_ROLES = [
  ["Product Owner", "Sets priorities and decides"],
  ["ADE Engineer", "Builds the app"],
  ["Core Engineer", "Builds Lervo's core"],
  ["Adversarial Reviewer", "Reviews changes to find what breaks"],
  ["Experience Designer", "Designs screens, motion, and words"],
  ["Release and Host Operations", "Releases and runs the hosts"],
];

const OTHER_ROLES = [
  ["Chief Executive Agent", "Leads a company of agents"],
  ["Designer", "Designs visuals"],
  ["Developer", "Writes and changes code"],
  ["Ideation", "Finds and shapes ideas"],
  ["Installed User and Channel Reviewer", "Checks the installed product"],
  ["Lervo Core and Knowledge Reviewer", "Reviews core and knowledge changes"],
  ["Marketer", "Plans and writes marketing"],
  ["Operations and Security Reviewer", "Reviews operations and security"],
  ["Independent Repository Verifier", "Verifies a repository on its own"],
  ["Researcher", "Finds and sums up sources"],
  ["Writer", "Writes documents"],
  ["New Role", "A role of this project's own, with its own name and work"],
];

/** The hire menu with every role, grouped, taller than the smallest window: its rows scroll. */
export function LongMenuDemo() {
  const [control, setControl] = useState<HTMLSpanElement | null>(null);
  // The control's own element: WebKit does not focus a button a click presses.
  const trigger = useRef<HTMLSpanElement>(null);
  const role = ([text, detail]: string[]) => ({
    text: text ?? "",
    detail: detail ?? "",
    run: () => undefined,
  });
  return (
    <span ref={trigger}>
      <Button variant="secondary" onClick={() => setControl(trigger.current)}>
        Hire
      </Button>
      {control === null ? null : (
        <PopoverMenu
          control={control}
          label="Hire"
          wide
          items={[
            { heading: "On the team" },
            ...TEAM_ROLES.map(role),
            { heading: "Other roles" },
            ...OTHER_ROLES.map(role),
          ]}
          onClose={() => setControl(null)}
        />
      )}
    </span>
  );
}
