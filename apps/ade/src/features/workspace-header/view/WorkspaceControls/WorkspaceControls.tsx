import { type KeyboardEvent, useCallback, useState } from "react";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { Button, Presence, TrashIcon, Waiting } from "@lervo/ui";

import {
  RequestFailure,
  useApplicationCommands,
  useListCache,
  useSessionHost,
} from "../../../../ports";
import { type RetireStep, retireWorkspace } from "../../../workspaces";
import { type Refusal, RemovalRefusal } from "../RemovalRefusal/RemovalRefusal";
import styles from "./WorkspaceControls.module.css";

type Step =
  | { kind: "idle" }
  /** `discard` asks to remove the workspace with the changes the core refused it for. */
  | { kind: "asking"; discard: boolean }
  | { kind: "waiting"; step: RetireStep }
  | { kind: "failed"; refusal: Refusal };

/** What Lervo is doing at each step, in place of the question once it is answered. */
const stepMessages: Readonly<Record<RetireStep, MessageDescriptor>> = {
  stopping: { id: "workspace.retire.stopping" },
  removing: { id: "workspace.retire.removing" },
};

/** The core's code for a refusal the session host passed on, or the session host's own code. */
function codeOf(failure: unknown): string {
  if (!(failure instanceof RequestFailure)) return "session_host_unavailable";
  const core = failure.parameters.coreCode;
  return typeof core === "string" ? core : failure.code;
}

/**
 * The refusal, and whether the focus goes with `question`: the pressed Remove holds it until the
 * question has faded out, and nothing does after that.
 */
function refusalOf(failure: unknown, question: HTMLElement | null): Refusal {
  const focused = document.activeElement;
  const focusLost =
    focused === null || focused === document.body || question?.contains(focused) === true;
  return { code: codeOf(failure), focusLost };
}

/**
 * The header's controls (Lervo ADE sessions, "Retiring a workspace"): when the core answers
 * `workspace.retire`, a quiet trash button. Pressing the trash button turns the
 * whole group into the question in place, with Cancel focused and Escape cancelling, and once
 * answered into what Lervo is doing, step by step. The group keeps its right edge while it changes,
 * so nothing beside it moves (ADE motion, "Changing in place"). A refusal brings the trash button
 * back and says why in a popover under it (`RemovalRefusal`). For a workspace with changes it offers
 * to remove it with them, after asking again, and the core keeps a copy of them first.
 */
export function WorkspaceControls(props: { workspaceId: string; retirable: boolean }) {
  const intl = useIntl();
  const host = useSessionHost();
  const commands = useApplicationCommands();
  const lists = useListCache();
  const [step, setStep] = useState<Step>({ kind: "idle" });
  // The trash button's group, which a refusal hangs from; it stays here while it fades out. While
  // two groups cross in place, the one that leaves never takes the new one's place here.
  const [group, setGroup] = useState<HTMLElement | null>(null);
  const groupRef = useCallback((element: HTMLSpanElement) => {
    setGroup(element);
    return () => setGroup((current) => (current === element ? null : current));
  }, []);

  const retire = (discardChanges: boolean, question: HTMLElement | null) => {
    setStep({ kind: "waiting", step: "removing" });
    retireWorkspace({
      host,
      commands,
      lists,
      workspaceId: props.workspaceId,
      discardChanges,
      onStep: (step) => setStep({ kind: "waiting", step }),
    }).catch((failure: unknown) =>
      setStep({ kind: "failed", refusal: refusalOf(failure, question) }),
    );
  };
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") setStep({ kind: "idle" });
  };

  const key = step.kind === "failed" ? "idle" : step.kind;
  return (
    <>
      <Presence as="span" contentKey={key} justify="end">
        {step.kind === "waiting" ? (
          <Waiting label={intl.formatMessage(stepMessages[step.step])} justify="end" />
        ) : step.kind === "asking" ? (
          // The question's answers are buttons; Escape on either cancels.
          // eslint-disable-next-line jsx-a11y/no-static-element-interactions
          <span className={styles.group} onKeyDown={cancelOnEscape}>
            <span className={styles.text}>
              {step.discard
                ? intl.formatMessage({ id: "workspace.retire.questionWithChanges" })
                : intl.formatMessage({ id: "workspace.retire.question" })}
            </span>
            <Button
              variant="secondary"
              onClick={(event) => retire(step.discard, event.currentTarget.parentElement)}
            >
              <FormattedMessage id="workspace.retire.confirm" />
            </Button>
            <Button
              variant="quiet"
              // The safe answer holds the focus, so Return never removes by accident.
              takesFocus
              onClick={() => setStep({ kind: "idle" })}
            >
              <FormattedMessage id="workspace.retire.cancel" />
            </Button>
          </span>
        ) : (
          <span ref={groupRef} className={styles.group}>
            <Presence as="span">
              {props.retirable ? (
                <Button
                  variant="quiet"
                  label={intl.formatMessage({ id: "workspace.retire.action" })}
                  onClick={() => setStep({ kind: "asking", discard: false })}
                >
                  <TrashIcon size="lg" />
                </Button>
              ) : null}
            </Presence>
          </span>
        )}
      </Presence>
      <RemovalRefusal
        refusal={step.kind === "failed" ? step.refusal : null}
        controls={group}
        onDismiss={() =>
          setStep((current) => (current.kind === "failed" ? { kind: "idle" } : current))
        }
        onRemoveWithChanges={() => setStep({ kind: "asking", discard: true })}
      />
    </>
  );
}
