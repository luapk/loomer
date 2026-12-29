/**
 * What a render will cost, worked out before it is asked for.
 *
 * Pure. The routes charge by the same counts: a fee to plan a board and one
 * credit for each shot written, then two candidate stills for each element
 * and one picture for each frame, at the chosen model's price.
 */

/** Credits charged for reading a script (about $0.10 of Claude). */
export const PARSE_CREDIT_COST = 2;

/**
 * Credits charged to plan a board: its look, its cast and its shot list.
 * Charged when writing starts, before the number of shots is known.
 */
export const PLAN_CREDIT_COST = 2;

/** Credits charged for each shot written in full. */
export const SHOT_WRITE_CREDIT_COST = 1;

/** Writing `shots` shot blocks, without the plan. */
export const shotsWritingCost = (shots: number): number =>
  Math.max(0, Math.floor(shots)) * SHOT_WRITE_CREDIT_COST;

/** Writing a whole board of `shots` shots: the plan and every shot. */
export const writingCost = (shots: number): number => PLAN_CREDIT_COST + shotsWritingCost(shots);

/** Candidate stills made for each character, place and prop. */
export const STILLS_PER_ELEMENT = 2;

/**
 * The board prices are quoted against: a 30-second film.
 *
 * Twelve frames is a shot every two and a half seconds, between the two real
 * boards in hand (Wrong Midnight cuts every 2.1 seconds, Leo every 5.4) and
 * in the usual range for a commercial. Those boards carry 13 elements over 21
 * shots and 6 over 14, so six for twelve.
 */
export const TYPICAL_BOARD = { seconds: 30, elements: 6, frames: 12 } as const;

export const stillsCost = (elements: number, perImage: number): number =>
  Math.max(0, elements) * STILLS_PER_ELEMENT * perImage;

export const framesCost = (frames: number, perImage: number): number =>
  Math.max(0, frames) * perImage;

/** A typical board from script to frames on one model: written, read, stills and frames. */
export const typicalBoardCost = (perImage: number): number =>
  writingCost(TYPICAL_BOARD.frames) +
  PARSE_CREDIT_COST +
  stillsCost(TYPICAL_BOARD.elements, perImage) +
  framesCost(TYPICAL_BOARD.frames, perImage);

/** Whole typical boards a number of credits pays for. */
export const boardsFrom = (credits: number, perImage: number): number =>
  Math.max(0, Math.floor(credits / typicalBoardCost(perImage)));

/** How many credits a render is short by. Zero when the balance covers it. */
export const shortBy = (cost: number, balance: number): number => Math.max(0, cost - balance);

export type NextRender = { what: 'stills' | 'frames'; count: number; cost: number; again: boolean };

/**
 * The render the main button would start, and its price.
 *
 * Before any stills exist that is the stills. Once a still is approved it is
 * the frames not yet rendered, or every frame again on a finished board.
 * Stills made but none approved: nothing to render yet.
 */
export function nextRender(input: {
  stillsMade: boolean;
  anyApproved: boolean;
  elements: number;
  frames: number;
  framesDone: number;
  perImage: number;
}): NextRender | null {
  const { stillsMade, anyApproved, elements, frames, framesDone, perImage } = input;
  if (!stillsMade) {
    if (elements <= 0) return null;
    return { what: 'stills', count: elements * STILLS_PER_ELEMENT, cost: stillsCost(elements, perImage), again: false };
  }
  if (!anyApproved || frames <= 0) return null;
  const left = frames - framesDone;
  const count = left > 0 ? left : frames;
  return { what: 'frames', count, cost: framesCost(count, perImage), again: left <= 0 };
}
