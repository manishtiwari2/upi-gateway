const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30, no DST

const DAY_MS = 24 * 60 * 60 * 1000;

/** Start of an IST calendar date given as YYYY-MM-DD, as a UTC Date. */
export function startOfIstDate(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00Z`) - IST_OFFSET_MS);
}

/** The start of the day after an IST date (so `to=2026-11-12` includes the whole of the 12th). */
export function startOfNextIstDate(date: string): Date {
  return new Date(startOfIstDate(date).getTime() + DAY_MS);
}

/** Start of the current calendar month in India, as a UTC Date. Monthly plan limits reset here. */
export function startOfIstMonth(now: Date = new Date()): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCDate(1);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

/** Start of the next calendar month in India. */
export function startOfNextIstMonth(now: Date = new Date()): Date {
  const start = startOfIstMonth(now);
  const ist = new Date(start.getTime() + IST_OFFSET_MS);
  ist.setUTCMonth(ist.getUTCMonth() + 1);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

/** Start of the current calendar day in India, as a UTC Date. Daily limits reset here. */
export function startOfIstDay(now: Date = new Date()): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}
