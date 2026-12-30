/** The page before the app is there (index.html). Everything that draws first tells it so. */
interface Opening {
  /** Light or dark for the page behind the door, as this device has it. */
  look(): void;
  /** The code that came in the address, once. The page takes it out of there before it asks for anything. */
  scanned: string | null;
  /** Something usable is on screen: the opening goes at once, wherever its motion is. */
  done(): void;
  /** Nothing usable will come: it says so, with a way to try again. */
  fail(): void;
}
export const opening = (window as unknown as { ahiOpening: Opening }).ahiOpening;
