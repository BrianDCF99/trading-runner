const PACIFIC_TIME_ZONE = "America/Los_Angeles";

const PACIFIC_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: PACIFIC_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

export function formatPacificDateTime(input?: string | number | Date | null): string {
  if (input === null || input === undefined) return "-";

  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return "-";

  return PACIFIC_FORMATTER.format(date);
}
