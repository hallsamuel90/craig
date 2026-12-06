import type { ShellInspectionRow } from "./data.js";
import type { TerminalRowSegment } from "../terminal-emulator.js";

/** Shared file/inspector selection and segment presentation. */
export function inspectionItemRow(
  id: string,
  segments: TerminalRowSegment[],
  selectedId: string | null,
  focused: boolean,
): ShellInspectionRow {
  return {
    id,
    text: segments.map(segment => segment.text).join(""),
    selected: id === selectedId,
    focused: id === selectedId && focused,
    segments,
  };
}

/** Matches the spaced, muted headings in Review inspection. */
export function inspectionGroup(id: string, title: string, rows: ShellInspectionRow[]): ShellInspectionRow[] {
  return rows.length ? [
    { id: `${id}-spacer`, text: "", muted: true },
    { id: `${id}-header`, text: title, muted: true },
    ...rows,
  ] : [];
}
