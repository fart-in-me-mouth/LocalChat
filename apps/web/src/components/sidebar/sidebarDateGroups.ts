export type SidebarDateGroup = "today" | "yesterday" | "previous7" | "previous30" | "older";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Buckets a last-activity time (ms since epoch) by calendar day, in the viewer's time zone. */
export function sidebarDateGroup(activityMs: number, now = new Date()): SidebarDateGroup {
  if (!Number.isFinite(activityMs)) return "older";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (activityMs >= startOfToday) return "today";
  if (activityMs >= startOfToday - DAY_MS) return "yesterday";
  if (activityMs >= startOfToday - 7 * DAY_MS) return "previous7";
  if (activityMs >= startOfToday - 30 * DAY_MS) return "previous30";
  return "older";
}
