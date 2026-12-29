import { mkdir } from "node:fs/promises";
import path from "node:path";

import { appendEvent, readAllEvents, type CraigEventInput } from "../domain/orchestration/index.js";
import { withEventJournalLock } from "../domain/orchestration/adapters/event-lock.js";
import { atomicWriteJson, readJsonIfExists } from "../shared/atomic-write.js";
import type { CraigPaths } from "../state/craig-paths.js";

interface FuryAuditCheckpoint {
  version: 1;
  recorded: string[];
}

// One writer per supervisor pass. Remember confirmed occurrences even after journal
// retention removes them. A crash before save is safe because append deduplicates IDs.
export async function createFuryAuditWriter(paths: CraigPaths) {
  const file = path.join(paths.orchestrationDir, "fury-event-reconciliation.json");
  const checkpoint = await readJsonIfExists<FuryAuditCheckpoint>(file);
  const recorded = new Set(checkpoint?.version === 1 ? checkpoint.recorded : []);
  let retained: Set<string> | undefined;
  let changed = false;

  return {
    async record(input: CraigEventInput & { id: string }): Promise<void> {
      if (recorded.has(input.id)) return;
      // Existing workspaces have no checkpoint. Read the journal once for all
      // historical runs, then use the normal locked append only for missing events.
      retained ??= await withEventJournalLock(paths, async () =>
        new Set((await readAllEvents(paths)).map((event) => event.id)));
      if (!retained.has(input.id)) await appendEvent(paths, input);
      recorded.add(input.id);
      changed = true;
    },
    async save(): Promise<void> {
      if (!changed) return;
      await mkdir(paths.orchestrationDir, { recursive: true });
      await atomicWriteJson(file, { version: 1, recorded: [...recorded] });
    },
  };
}
