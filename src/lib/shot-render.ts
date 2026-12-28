/**
 * The single Gemini call that turns a shot prompt plus its conditioning images
 * into a frame. Shared by the board run and the single-frame regen.
 *
 * Part order is deliberate and load-bearing:
 *   1. style declaration   — the medium is fixed before any image is seen
 *   2. style images        — look only (currently always empty; see callers)
 *   3. spatial reference   — the previous frame, watercolour mode only
 *   4. identity references — each behind its own label
 *   5. screen binding      — while those labels are the latest thing in context
 *   6. the shot prompt
 */

import { Modality, type GoogleGenAI } from '@google/genai';
import { conditioningLabel } from './entity-labels';
import { isAspectConfigRejection } from './aspect-ratio';

import { GEOGRAPHY_REFERENCE_NOTE } from './scene-master';

export type LoadedImage = { data: string; mimeType: string };

/** Fetches an image for conditioning. A failed fetch yields null rather than failing the shot. */
export async function fetchImageAsBase64(url: string): Promise<LoadedImage | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? 'image/jpeg';
    const mimeType = contentType.split(';')[0]?.trim() ?? 'image/jpeg';
    const arrayBuffer = await res.arrayBuffer();
    const data = Buffer.from(arrayBuffer).toString('base64');
    return { data, mimeType };
  } catch {
    return null;
  }
}

export interface RenderShotInput {
  ai: GoogleGenAI;
  model: string;
  prompt: string;
  styleDeclaration: string;
  /** Identity references, already loaded, each with the label the prompt uses for it. */
  conditioning: { name: string; img: LoadedImage }[];
  /**
   * The preceding frame in the scene. Only safe in WATERCOLOUR_SKETCH mode: in
   * photoreal the output medium matches the reference, so the model composites
   * its content instead of reading it for positions.
   */
  prevFrame?: LoadedImage | null;
  /** The scene's wide shot, as a guide to where things are — see scene-master.ts. */
  geographyRef?: LoadedImage | null;
  /** Look-only images for STYLE_REF mode. */
  styleRefImages?: LoadedImage[];
  /** Ties each identity reference to one person on screen — see screen-binding.ts. */
  screenBinding?: string | null;
  /** Canvas to request — see modelAspectRatio(). Omit to take the model default. */
  aspectRatio?: string | null;
}

const STYLE_REFERENCE_NOTE =
  '[STYLE REFERENCE — LOOK ONLY, LOWEST CONTENT PRIORITY. Reproduce the colour palette, lighting quality, rendering technique, texture, line quality and overall aesthetic of the image(s) below. They define HOW the frame is rendered and NOTHING about what it contains. Do NOT take any character, face, body, costume, object, location or composition from them. Where a style image and an identity reference disagree about how something LOOKS AS A THING, the identity reference always wins; the style images only govern the medium.]';

const SPATIAL_REFERENCE_NOTE =
  '[SPATIAL LAYOUT REFERENCE — DO NOT COPY CONTENT: The image below is the immediately preceding shot in this scene. DO NOT reproduce, embed, overlay, inset, or include ANY visual content from it in your output. DO NOT use it as a source of characters, objects, backgrounds, colours, or style. Read it ONLY for: (1) which screen-side each character occupies (left vs right of frame), (2) eyeline directions, (3) positions of major environmental elements. Your output image must contain ONLY what the following shot description specifies.]';

const IDENTITY_REFERENCES_NOTE =
  '[IDENTITY REFERENCES: The labelled images below define ONLY the visual appearance of each entity — its shape, colour, texture, materials, and distinguishing features. Extract this visual identity and render it in the OUTPUT STYLE declared above. DO NOT copy the spatial position, orientation, camera angle, perspective geometry, or compositional arrangement from any reference image. The shot description governs ALL composition — where entities are placed, which direction they face, how the camera frames the scene. References answer "what does it look like?" only; the shot prompt answers "how is the scene composed?". A reference is not a request to show the thing: draw only who and what the shot description puts in view. A reference says nothing about size either. Each one fills its own canvas whether it is a matchstick or a tower, so take real sizes from the REAL SIZES list and the description. DISREGARD any colour, material, or appearance adjective in the prompt text for these entities — the reference image overrides it. Do NOT copy the photographic medium of the references. Lettering, numerals or logos visible in a reference are not part of the design unless the shot description spells out that text: where it does not, draw that surface plain.]';

/**
 * Renders one frame. Returns null when the model answers without an image.
 *
 * Only a 429 is retried — 400s are deterministic. A billing or quota block is
 * rethrown with a hint the user can act on.
 */
export async function renderShotImage({
  ai,
  model,
  prompt,
  styleDeclaration,
  conditioning,
  prevFrame = null,
  geographyRef = null,
  styleRefImages = [],
  screenBinding = null,
  aspectRatio = null,
}: RenderShotInput): Promise<LoadedImage | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- GoogleGenAI Part type varies by version
  const parts: any[] = [];

  parts.push({ text: styleDeclaration });

  if (styleRefImages.length > 0) {
    parts.push({ text: STYLE_REFERENCE_NOTE });
    for (const img of styleRefImages) {
      parts.push({ inlineData: { data: img.data, mimeType: img.mimeType } });
    }
  }

  if (prevFrame) {
    parts.push({ text: SPATIAL_REFERENCE_NOTE });
    parts.push({ inlineData: { data: prevFrame.data, mimeType: prevFrame.mimeType } });
  }

  if (geographyRef) {
    parts.push({ text: GEOGRAPHY_REFERENCE_NOTE });
    parts.push({ inlineData: { data: geographyRef.data, mimeType: geographyRef.mimeType } });
  }

  if (conditioning.length > 0) {
    parts.push({ text: IDENTITY_REFERENCES_NOTE });
    for (const { name, img } of conditioning) {
      parts.push({ text: `[Reference — ${conditioningLabel(name)}:]` });
      parts.push({ inlineData: { data: img.data, mimeType: img.mimeType } });
    }
  }

  if (screenBinding) parts.push({ text: screenBinding });

  parts.push({ text: prompt });

  // Without an explicit canvas the model takes its shape from the input
  // images, so frames on one board came out in whatever shape their
  // references happened to be.
  let canvas = aspectRatio;

  const delays = [5000, 15000, 30000];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: {
          responseModalities: [Modality.IMAGE],
          ...(canvas ? { imageConfig: { aspectRatio: canvas } } : {}),
        },
      });
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          return {
            data: part.inlineData.data,
            mimeType: part.inlineData.mimeType ?? 'image/jpeg',
          };
        }
      }
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // A model that does not offer this canvas must not cost the frame: drop
      // the setting and go again. The prompt still states the frame format.
      if (canvas && isAspectConfigRejection(msg)) {
        canvas = null;
        attempt -= 1;
        continue;
      }
      const msgLower = msg.toLowerCase();
      const isSpendingCap = msgLower.includes('spending cap') || (msgLower.includes('monthly') && msgLower.includes('cap'));
      const is403 = msg.includes('"code":403') || msg.includes('status: 403') || msg.includes('HTTP 403');
      const mentionsBilling = msgLower.includes('billing') || msgLower.includes('payment');
      const isHardBlock = is403 || mentionsBilling || isSpendingCap;
      const is429 = msg.includes('"code":429') || msg.includes('status: 429') || msg.includes('HTTP 429');
      const isRateLimit = is429 && !isHardBlock;
      if (isRateLimit && attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]!));
        continue;
      }
      if (isHardBlock) {
        const hint = isSpendingCap
          ? 'Monthly spending cap exceeded — raise or remove the cap at aistudio.google.com (Billing → Manage spending).'
          : 'Google AI quota/billing error — check your plan at ai.google.dev.';
        throw new Error(`${hint} Raw: ${msg}`);
      }
      throw err;
    }
  }
  return null;
}
