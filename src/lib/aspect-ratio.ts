/**
 * The board's frame shape, and how it reaches the image model and the screen.
 *
 * `style_lock.aspect_ratio` used to be printed in the PDF header and nowhere
 * else: the image model was never told the frame shape, and the UI cropped
 * every frame to 16:9 whatever the board declared.
 *
 * The model only offers a fixed set of canvases, so a cinema ratio is rendered
 * on the nearest wider-or-equal canvas and cropped to the exact shape for
 * display. The crop is always top-and-bottom and never more than ~4%.
 */

export const BOARD_ASPECT_RATIOS = ['16:9', '9:16', '1:1', '2.39:1', '2.35:1', '4:3', '1.85:1'] as const;
export type BoardAspectRatio = (typeof BOARD_ASPECT_RATIOS)[number];

const DEFAULT_RATIO: BoardAspectRatio = '16:9';

/** The canvas requested from the image model for each board ratio. */
const MODEL_CANVAS: Record<BoardAspectRatio, string> = {
  '16:9': '16:9',
  '9:16': '9:16',
  '1:1': '1:1',
  '4:3': '4:3',
  '2.39:1': '21:9',
  '2.35:1': '21:9',
  '1.85:1': '16:9',
};

function normalise(ratio: string | null | undefined): BoardAspectRatio {
  return (BOARD_ASPECT_RATIOS as readonly string[]).includes(ratio ?? '')
    ? (ratio as BoardAspectRatio)
    : DEFAULT_RATIO;
}

/** Width divided by height. */
export function aspectValue(ratio: string | null | undefined): number {
  const [w, h] = normalise(ratio).split(':').map(Number);
  return (w ?? 16) / (h ?? 9);
}

/** The `imageConfig.aspectRatio` value to request for a board ratio. */
export function modelAspectRatio(ratio: string | null | undefined): string {
  return MODEL_CANVAS[normalise(ratio)];
}

/** CSS `aspect-ratio` value — pair with `object-fit: cover` to show the exact frame. */
export function cssAspectRatio(ratio: string | null | undefined): string {
  const [w, h] = normalise(ratio).split(':');
  return `${w} / ${h}`;
}

/** True when the delivered canvas is cropped to reach the board's exact shape. */
export function isCroppedForDisplay(ratio: string | null | undefined): boolean {
  const board = normalise(ratio);
  return MODEL_CANVAS[board] !== board;
}

/**
 * The line that tells the model what shape it is composing for.
 *
 * When the frame will be cropped, the model is told to keep the action clear
 * of the edges that are lost — otherwise a head framed to the top of a 21:9
 * canvas loses its hairline at 2.39:1.
 */
export function buildAspectLine(ratio: string | null | undefined): string {
  const board = normalise(ratio);
  const value = aspectValue(board);
  const orientation = value > 1.05 ? 'landscape' : value < 0.95 ? 'portrait' : 'square';
  const base = `FRAME FORMAT: ${board} ${orientation}. Compose for this exact frame shape — the full width and height are picture, with no letterbox bars, borders or mattes drawn into the image.`;
  if (!isCroppedForDisplay(board)) return base;
  return `${base} The image is delivered on a ${MODEL_CANVAS[board]} canvas and trimmed top and bottom to ${board}: keep faces, hands and story-critical objects clear of the top and bottom edges.`;
}

/**
 * Whether an image-model error is the API refusing the aspect setting itself,
 * as opposed to refusing the prompt. Used to retry once without it rather than
 * fail a frame over a canvas the model does not offer.
 */
export function isAspectConfigRejection(message: string): boolean {
  const m = message.toLowerCase();
  const invalid = m.includes('invalid_argument') || m.includes('"code":400') || m.includes('status: 400');
  const aboutAspect = m.includes('aspect') || m.includes('image_config') || m.includes('imageconfig');
  return invalid && aboutAspect;
}
