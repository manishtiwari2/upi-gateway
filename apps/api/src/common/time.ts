const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30, no DST

/** Start of the current calendar day in India, as a UTC Date. Daily limits reset here. */
export function startOfIstDay(now: Date = new Date()): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}
