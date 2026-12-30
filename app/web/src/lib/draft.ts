/** What is left in a box once `sent` went out of it: nothing, or everything that stands there when he changed it since. Words shown twice are better than words lost. */
export const leftOver = (now: string, sent: string): string => (now === sent ? "" : now);
