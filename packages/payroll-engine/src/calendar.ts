import { dayOfWeek } from "./dates.js";
import type { DayType, PayrollConfig } from "./types.js";

export function classifyDay(date: string, config: PayrollConfig): DayType {
  if (config.publicHolidays.includes(date)) return "PUBLIC_HOLIDAY";
  if (config.restDays.includes(dayOfWeek(date))) return "REST_DAY";
  return "WORKING_DAY";
}

/** Working days = not a rest day and not a public holiday. Used for leave counting (FR-2.3). */
export const isWorkingDay = (date: string, config: PayrollConfig): boolean =>
  classifyDay(date, config) === "WORKING_DAY";
