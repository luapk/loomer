/**
 * Asks Google which image models this key can use. Server only.
 *
 * The answer is what the picker is built from, so a model Google releases
 * shows up without a deploy and one it switches off drops out.
 */
import { GoogleGenAI } from '@google/genai';
import { looksLikeImageModel, type ListedModel } from './image-models';

const CACHE_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 8000;

let cache: { listed: ListedModel[]; expiresAt: number } | null = null;

/**
 * The image models Google lists for our key, or null when it cannot be asked
 * (no key, no network, or a list with nothing in it we recognise). Null means
 * "unknown", never "none": the caller falls back to what it already knows.
 */
export async function listedImageModels(): Promise<ListedModel[] | null> {
  const apiKey = process.env.GOOGLE_AI_API_KEY;
  if (!apiKey) return null;
  if (cache && cache.expiresAt > Date.now()) return cache.listed;

  try {
    const ai = new GoogleGenAI({ apiKey });
    const pager = await ai.models.list({
      config: { pageSize: 200, abortSignal: AbortSignal.timeout(TIMEOUT_MS) },
    });
    const listed: ListedModel[] = [];
    for await (const model of pager) {
      const id = (model.name ?? '').replace(/^models\//, '');
      if (!looksLikeImageModel(id, model.supportedActions)) continue;
      listed.push({ id, displayName: model.displayName, actions: model.supportedActions });
    }
    if (listed.length === 0) return null;
    cache = { listed, expiresAt: Date.now() + CACHE_MS };
    return listed;
  } catch (err) {
    console.warn('[image-models] could not list models:', err instanceof Error ? err.message : err);
    return null;
  }
}
