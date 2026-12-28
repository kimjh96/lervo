import { useCallback, useState } from "react";

import type { AgentSheet } from "../../model/sheets";
import { useAgentStore } from "../../model/store";
import { HireSheet } from "../HireSheet/HireSheet";
import { RoleSheet } from "../RoleSheet/RoleSheet";

const sheetKey = (sheet: AgentSheet) => (sheet.kind === "hire" ? "hire" : `role:${sheet.roleId}`);

/**
 * The agents' sheet over Lervo, hiring or a project role's words, once one is opened. It stays
 * while it closes: Cancel, Escape, and a change that succeeds all play its closing before it
 * unmounts (ADE motion, "Overlays: command palette, menus, popovers"). When one sheet opens
 * another, such as "Edit role" from hiring, the first closes as it would on Cancel while the
 * second opens, instead of the first vanishing in one frame.
 */
export function AgentSheets() {
  const sheet = useAgentStore((store) => store.sheet);
  const [sheets, setSheets] = useState<readonly AgentSheet[]>(sheet === null ? [] : [sheet]);
  const latest = sheets.at(-1);
  if (sheet !== null && (latest === undefined || sheetKey(sheet) !== sheetKey(latest)))
    setSheets([...sheets.filter((shown) => sheetKey(shown) !== sheetKey(sheet)), sheet]);
  const gone = useCallback(
    (key: string) => setSheets((shown) => shown.filter((candidate) => sheetKey(candidate) !== key)),
    [],
  );
  return sheets.map((shown) => {
    const key = sheetKey(shown);
    const dismissed = sheet === null || sheetKey(sheet) !== key;
    // motion: Overlays: command palette, menus, popovers
    return shown.kind === "hire" ? (
      <HireSheet key={key} roleId={shown.roleId} dismissed={dismissed} onGone={() => gone(key)} />
    ) : (
      <RoleSheet key={key} roleId={shown.roleId} dismissed={dismissed} onGone={() => gone(key)} />
    );
  });
}
