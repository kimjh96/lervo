import { useState, useRef } from "react";
import { Button, PopoverMenu } from "@lervo/ui";

/** "Add Project" with its menu, which opens below the button at the button's width. */
export function PopoverMenuDemo() {
  const [control, setControl] = useState<HTMLSpanElement | null>(null);
  // The control's own element: WebKit does not focus a button a click presses.
  const trigger = useRef<HTMLSpanElement>(null);
  return (
    <span ref={trigger}>
      <Button variant="secondary" onClick={() => setControl(trigger.current)}>
        Add Project
      </Button>
      {control === null ? null : (
        <PopoverMenu
          control={control}
          label="Add Project"
          items={[
            { text: "Open Folder", shortcut: "⌘O", run: () => undefined },
            { text: "Clone Repository", run: () => undefined },
            { text: "New Project", run: () => undefined },
          ]}
          onClose={() => setControl(null)}
        />
      )}
    </span>
  );
}
