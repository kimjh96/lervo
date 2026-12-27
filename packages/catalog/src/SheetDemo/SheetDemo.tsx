import { useState } from "react";
import {
  Button,
  Sheet,
  SheetActions,
  SheetButton,
  SheetField,
  SheetHeading,
  TextField,
} from "@lervo/ui";

export function SheetDemo() {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [name, setName] = useState("");
  return (
    <span>
      <Button
        variant="secondary"
        onClick={() => {
          setDismissed(false);
          setOpen(true);
        }}
      >
        Hire an Agent
      </Button>
      {open ? (
        <Sheet
          labelledBy="catalog-sheet-title"
          dismissed={dismissed}
          onClose={() => setDismissed(true)}
          onGone={() => setOpen(false)}
        >
          {(close) => (
            <>
              <SheetHeading
                id="catalog-sheet-title"
                title="Hire an Agent"
                subtitle="Name them like a person, such as Bora. Their role says what they do."
              />
              <SheetField label="Name">
                <TextField look="boxed" value={name} placeholder="Bora" onChange={setName} />
              </SheetField>
              <SheetActions>
                <SheetButton variant="secondary" onClick={close}>
                  Cancel
                </SheetButton>
              </SheetActions>
            </>
          )}
        </Sheet>
      ) : null}
    </span>
  );
}
