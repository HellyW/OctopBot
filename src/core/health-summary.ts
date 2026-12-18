/**
 * Pure date-window logic for the health.summary device tool: the local
 * calendar days a step-count query covers, oldest first, ending today.
 * The platform wrapper (`src/platform/health.ts`) fills in the counts.
 */

export interface HealthDayWindow {
  /** Local calendar day, YYYY-MM-DD. */
  date: string;
  /** Local midnight at the start of the day, epoch ms. */
  start: number;
  /** Local midnight at the start of the next day, epoch ms. */
  end: number;
}

const pad = (value: number): string => String(value).padStart(2, '0');

export function healthDayWindows(days: number, now: Date): HealthDayWindow[] {
  const count = Math.min(30, Math.max(1, Math.round(days)));
  const windows: HealthDayWindow[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset + 1);
    windows.push({
      date: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
      start: start.getTime(),
      end: end.getTime(),
    });
  }
  return windows;
}
