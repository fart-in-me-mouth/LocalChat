import { msg, type Msg } from "gt-react";

export type TemplateIconId = "finances" | "meals" | "email" | "sleep" | "flights" | "briefing";

export interface ScheduledTaskTemplate {
  readonly id: string;
  readonly icon: TemplateIconId;
  readonly accentClassName: string;
  readonly title: string | Msg;
  readonly description: string | Msg;
  readonly cadenceHint: string | Msg;
  readonly prompt: string;
  readonly scheduleKind: "daily" | "weekly";
  readonly timeOfDay: string;
  readonly weekdays?: ReadonlyArray<number> | undefined;
  readonly requiredPlugin?: string | undefined;
  readonly requiredPluginName?: string | Msg | undefined;
  readonly spacePageDefault?: boolean | undefined;
}

export const SCHEDULED_TASK_TEMPLATES: ReadonlyArray<ScheduledTaskTemplate> = [
  {
    id: "weekly-finances-update",
    icon: "finances",
    accentClassName: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
    title: msg("Weekly finances update"),
    description: msg("Review my recent spending, and anything that needs attention."),
    cadenceHint: msg("Weekly · Sun 9:00 AM"),
    prompt:
      "Review my recent spending, highlight unusual transactions or upcoming recurring bills, summarize spending by category, and flag anything that needs attention this week.",
    scheduleKind: "weekly",
    timeOfDay: "09:00",
    weekdays: [0],
  },
  {
    id: "weekly-meal-plan",
    icon: "meals",
    accentClassName: "bg-amber-500/12 text-amber-600 dark:text-amber-300",
    title: msg("Weekly meal plan"),
    description: msg("Plan meals for the week and make a grocery list."),
    cadenceHint: msg("Weekly · Sun 10:00 AM"),
    prompt:
      "Plan balanced breakfasts, lunches, and dinners for the upcoming week with quick prep times, and organize a grouped grocery list by store aisle.",
    scheduleKind: "weekly",
    timeOfDay: "10:00",
    weekdays: [0],
  },
  {
    id: "email-monitor",
    icon: "email",
    accentClassName: "bg-rose-500/12 text-rose-600 dark:text-rose-300",
    title: msg("Email monitor"),
    description: msg("Scan my emails and let me know anything that needs my attention."),
    cadenceHint: msg("Daily · 8:00 AM"),
    prompt:
      "Scan my recent unread emails, surface urgent messages, deadlines, or action items that need a reply today, and draft short suggested replies for the most important ones.",
    scheduleKind: "daily",
    timeOfDay: "08:00",
    requiredPlugin: "gmail",
    requiredPluginName: msg("Gmail"),
  },
  {
    id: "sleep-coaching",
    icon: "sleep",
    accentClassName: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
    title: msg("Sleep coaching"),
    description: msg("Track my sleep quality and help me improve my habits."),
    cadenceHint: msg("Daily · 9:30 PM"),
    prompt:
      "Check in on my sleep quality and wind-down routine tonight, review recent patterns, and suggest one small, actionable adjustment to help me sleep deeper.",
    scheduleKind: "daily",
    timeOfDay: "21:30",
  },
  {
    id: "find-flights",
    icon: "flights",
    accentClassName: "bg-sky-500/12 text-sky-600 dark:text-sky-300",
    title: msg("Find flights for a trip"),
    description: msg("Find the best deal on flights for an upcoming trip."),
    cadenceHint: msg("Daily · 9:00 AM"),
    prompt:
      "Search for the best current flight deals for my upcoming trip, compare nonstop vs. one-stop fares across dates, and alert me if prices drop below my target budget.",
    scheduleKind: "daily",
    timeOfDay: "09:00",
    requiredPlugin: "web-search",
    requiredPluginName: msg("Web Search"),
  },
  {
    id: "daily-morning-briefing",
    icon: "briefing",
    accentClassName: "bg-violet-500/12 text-violet-600 dark:text-violet-300",
    title: msg("Daily morning briefing"),
    description: msg(
      "Compile today's news, calendar events, and priorities into a living Space page.",
    ),
    cadenceHint: msg("Daily · 7:30 AM"),
    prompt:
      "Compile today's top news highlights, upcoming calendar events, and my top three priorities into a crisp, scannable daily morning briefing.",
    scheduleKind: "daily",
    timeOfDay: "07:30",
    spacePageDefault: true,
  },
];
