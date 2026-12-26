/**
 * Writing that came from the model, tidied for the screen.
 *
 * Shot descriptors, functions and notes arrive punctuated however the writing
 * stage chose, which is often with dashes. The interface doesn't use them, so
 * a spaced dash becomes a comma on the way to the screen. The stored text is
 * never changed: prompts are shown and edited exactly as they are.
 */
export function displayText(text: string | null | undefined): string {
  if (!text) return '';
  return text
    // A spaced en dash between numbers is a range ("shots 3 – 5"), so it stays.
    .replace(/(?<!\d)\s+–\s+|\s+–\s+(?!\d)/g, ', ')
    .replace(/\s*—\s*/g, ', ');
}
