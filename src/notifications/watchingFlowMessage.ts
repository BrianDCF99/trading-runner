export interface WatchingFlowRow {
  symbol: string;
  phase: string;
  nextAlert: string;
}

interface FlowSection {
  title: string;
  rows: WatchingFlowRow[];
}

export interface WatchingFlowOptions {
  title?: string;
  phaseToSectionTitle?: Record<string, string>;
  sectionOrder?: string[];
}

function resolveSectionTitle(phase: string, options?: WatchingFlowOptions): string | null {
  const override = options?.phaseToSectionTitle?.[phase];
  if (override) return override;
  if (phase === "WATCHING") return "WATCHING";
  if (phase === "READY_LEG1") return "LEG1";
  if (phase === "READY_LEG2") return "LEG2";
  if (phase === "READY_S7") return "S7";
  if (phase === "READY_CLOSE") return null;
  if (phase === "HOLDING_LEG1") return null;
  if (phase === "HOLDING_LEG1_LEG2") return null;
  if (phase === "HOLDING_S7") return null;
  if (phase === "CLOSED") return "CLOSED";
  if (phase === "SKIPPED") return null;
  return null;
}

const sectionOrder = [
  "WATCHING",
  "LEG1",
  "LEG2",
  "S7",
  "CLOSED",
];

export function formatWatchingFlowMessage(rows: WatchingFlowRow[], options?: WatchingFlowOptions): string {
  const heading = options?.title ?? "Watching";
  const orderedSections = options?.sectionOrder ?? sectionOrder;

  if (rows.length === 0) {
    return [`👀 <b>${heading}</b>`, "No active tracked coins right now."].join("\n");
  }

  const bySection = new Map<string, WatchingFlowRow[]>();
  for (const row of rows) {
    const title = resolveSectionTitle(row.phase, options);
    if (!title) continue;
    const sectionRows = bySection.get(title) ?? [];
    sectionRows.push(row);
    bySection.set(title, sectionRows);
  }

  const sections: FlowSection[] = [];
  for (const title of orderedSections) {
    const sectionRows = bySection.get(title);
    if (!sectionRows || sectionRows.length === 0) continue;
    sections.push({ title, rows: sectionRows.sort((a, b) => a.symbol.localeCompare(b.symbol)) });
  }

  for (const [title, sectionRows] of bySection.entries()) {
    if (sections.some((section) => section.title === title)) continue;
    sections.push({ title, rows: sectionRows.sort((a, b) => a.symbol.localeCompare(b.symbol)) });
  }

  if (sections.length === 0) {
    return [`👀 <b>${heading}</b>`, "No active tracked coins right now."].join("\n");
  }

  const lines = [`👀 <b>${heading}</b>`, ""];
  for (const section of sections) {
    lines.push(`<b>${section.title}</b>`);
    section.rows.forEach((row, index) => lines.push(`${index + 1}. <b>${row.symbol}</b> | ${row.nextAlert}`));
    lines.push("");
  }

  return lines.join("\n");
}
