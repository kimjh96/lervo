// The catalog's interactive demos: components shown with the state a person changes, such as a
// presence that comes and goes or a field that takes text (ADE design system, "Components").
import { useState, useRef } from "react";
import {
  ArrowUpIcon,
  AttachmentTray,
  Button,
  FileChip,
  IconButton,
  ImageViewer,
  InputCard,
  InputField,
  Mark,
  PopoverMenu,
  SegmentedControl,
  Select,
  Sheet,
  SheetActions,
  SheetButton,
  SheetField,
  SheetHeading,
  SuggestionList,
  TextField,
  type TrayImage,
} from "@lervo/ui";

export function SegmentedDemo(props: { disabled?: boolean }) {
  const [value, setValue] = useState<"native" | "cli">("native");
  return (
    <SegmentedControl
      label="Show as"
      options={[
        { value: "native", text: "Conversation" },
        { value: "cli", text: "Terminal" },
      ]}
      value={value}
      onChange={setValue}
      disabled={props.disabled ?? false}
    />
  );
}

export function CardDemo(props: {
  surface: "input" | "floating";
  /** `stacked` as the start card; `growing` stays one line and grows as its text wraps or breaks. */
  layout: "stacked" | "growing";
  dropHint?: string;
}) {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const stacked = props.layout === "stacked";
  const writing = focused || text !== "";
  return (
    <div style={{ width: "100%", maxWidth: "var(--layout-start-max-width)" }}>
      <InputCard
        surface={props.surface}
        layout={stacked ? "stacked" : "line"}
        onFocusWithin={setFocused}
        dropHint={props.dropHint}
        onSubmit={() => setText("")}
      >
        <InputField
          size={stacked ? "input" : "body"}
          rows={stacked ? 3 : 1}
          maxLines={stacked ? undefined : 8}
          label="Instruction"
          placeholder={
            stacked
              ? "Describe the work, as you would to a colleague"
              : "Reply or give a new instruction"
          }
          value={text}
          onChange={setText}
          onSubmit={() => setText("")}
        />
        {stacked || writing ? (
          <IconButton
            type="submit"
            round
            label="Send"
            icon={<ArrowUpIcon size="lg" />}
            disabled={text.length === 0}
          />
        ) : null}
      </InputCard>
    </div>
  );
}

export function SelectDemo() {
  const [value, setValue] = useState("claude");
  return (
    <Select
      label="Agent"
      value={value}
      options={[
        { value: "claude", text: "Claude Code" },
        { value: "codex", text: "Codex (not installed)", disabled: true },
      ]}
      onChange={setValue}
    />
  );
}

/** A small picture for the image demos, drawn inline so the catalog needs no asset. */
export function samplePicture(hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="hsl(${hue} 45% 32%)"/><rect x="24" y="24" width="180" height="14" rx="4" fill="hsl(${hue} 30% 70%)"/><rect x="24" y="52" width="250" height="10" rx="4" fill="hsl(${hue} 25% 55%)"/><rect x="24" y="72" width="210" height="10" rx="4" fill="hsl(${hue} 25% 55%)"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function AttachmentTrayDemo() {
  const [images, setImages] = useState<TrayImage[]>([
    {
      key: "a",
      src: samplePicture(220),
      alt: "Image 1, 1568 × 980",
      removeLabel: "Remove image 1",
    },
    {
      key: "c",
      src: samplePicture(20),
      alt: "Preparing image 2",
      removeLabel: "Remove image 2",
      preparing: true,
    },
    {
      key: "d",
      src: undefined,
      alt: "Reading image 3",
      removeLabel: "Remove image 3",
      preparing: true,
    },
  ]);
  const [files, setFiles] = useState([
    {
      key: "f",
      name: "report.pdf",
      detail: "Downloads · 1.2 MB",
      badge: "PDF",
      folder: false,
      removeLabel: "Remove report.pdf",
    },
    {
      key: "g",
      name: "design-handoff",
      detail: "Documents · Folder",
      badge: "",
      folder: true,
      removeLabel: "Remove design-handoff",
    },
  ]);
  // As wide as its place, up to the start card's width, as the input card that holds it is.
  return (
    <div style={{ width: "100%", maxWidth: "var(--layout-start-max-width)" }}>
      <AttachmentTray
        images={images}
        files={files}
        onRemove={(key) => {
          setImages(images.filter((image) => image.key !== key));
          setFiles(files.filter((file) => file.key !== key));
        }}
        onOpenImage={() => undefined}
        onOpenFile={() => undefined}
      />
    </div>
  );
}

/** A folder: its name over the folder it is in, and the whole path as its tooltip. */
export function FolderChipDemo() {
  return (
    <FileChip
      size="message"
      folder
      name="fix-the-build"
      detail="web"
      badge=""
      path="/Users/lervo/worktrees/web/fix-the-build"
      onOpen={() => undefined}
    />
  );
}

export function FileChipDemo(props: { size: "tray" | "message"; missing?: boolean }) {
  return (
    <FileChip
      size={props.size}
      name="signups-2026-11.csv"
      detail={props.missing ? "Moved or deleted" : "Desktop"}
      badge="CSV"
      missing={props.missing}
      onOpen={() => undefined}
    />
  );
}

export function ImageViewerDemo() {
  const [index, setIndex] = useState<number | null>(null);
  const images = [
    { src: samplePicture(220), alt: "Image 1 of 2, 1568 × 980" },
    { src: samplePicture(150), alt: "Image 2 of 2, 1200 × 800" },
  ];
  return (
    <span>
      <Button variant="secondary" onClick={() => setIndex(0)}>
        Open two images
      </Button>
      {index === null ? null : (
        <ImageViewer
          images={images}
          index={index}
          labels={{
            dialog: "Image",
            close: "Close",
            previous: "Previous image",
            next: "Next image",
            count: `${index + 1} / ${images.length}`,
          }}
          onIndex={setIndex}
          onClose={() => setIndex(null)}
        />
      )}
    </span>
  );
}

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

const TEAM_ROLES = [
  ["Product Owner", "Sets priorities and decides"],
  ["ADE Engineer", "Builds the app"],
  ["Core Engineer", "Builds Lervo's core"],
  ["Adversarial Reviewer", "Reviews changes to find what breaks"],
  ["Experience Designer", "Designs screens, motion, and words"],
  ["Release and Host Operations", "Releases and runs the hosts"],
];
const OTHER_ROLES = [
  ["Chief executive agent", "Leads a company of agents"],
  ["Designer", "Designs visuals"],
  ["Developer", "Writes and changes code"],
  ["Ideation", "Finds and shapes ideas"],
  ["Installed user and channel reviewer", "Checks the installed product"],
  ["Lervo core and knowledge reviewer", "Reviews core and knowledge changes"],
  ["Marketer", "Plans and writes marketing"],
  ["Operations and security reviewer", "Reviews operations and security"],
  ["Independent repository verifier", "Verifies a repository on its own"],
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

/** The mention suggestions as an `@` in the reply card opens them, above the control. */
export function SuggestionListDemo() {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  // The control's own bounds: WebKit does not focus a button a click presses.
  const trigger = useRef<HTMLSpanElement>(null);
  const [active, setActive] = useState(0);
  return (
    <span ref={trigger}>
      <Button
        variant="secondary"
        onClick={() => setAnchor(trigger.current?.getBoundingClientRect() ?? null)}
      >
        Type @
      </Button>
      <SuggestionList
        id="catalog-suggestions"
        label="Agents to mention"
        open={anchor !== null}
        anchor={anchor ?? { left: 0, top: 0 }}
        items={[
          {
            key: "agt_catalog_1",
            text: "Arin",
            detail: "Researcher",
            leading: <Mark id="agt_catalog_1" name="Arin" src={null} size="sm" shape="round" />,
          },
          {
            key: "agt_catalog_2",
            text: "Tarin",
            detail: "Joins when mentioned · CEO",
            leading: <Mark id="agt_catalog_2" name="Tarin" src={null} size="sm" shape="round" />,
          },
        ]}
        active={active}
        onActive={setActive}
        onChoose={() => setAnchor(null)}
      />
    </span>
  );
}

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
