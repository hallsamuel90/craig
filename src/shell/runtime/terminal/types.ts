import type { TerminalBackend, TerminalScreenRow } from "./terminal-emulator.js";
export type TerminalStatus = "idle" | "running" | "exited" | "failed";
export interface TerminalViewState {
  status: TerminalStatus;
  bracketedPaste?: boolean;
  backend?: TerminalBackend;
  rows: TerminalScreenRow[];
  error: string | null;
  scrolledBack?: boolean;
}
