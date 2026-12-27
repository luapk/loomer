import { NextResponse } from 'next/server';
import { requireSession } from '@/src/lib/auth';
import { listedImageModels } from '@/src/lib/image-model-list';
import { offeredModels, type OfferedModel } from '@/src/lib/image-models';

export const dynamic = 'force-dynamic';

export interface ImageModel extends OfferedModel {
  available: boolean;
}

export interface ImageModelsResponse {
  models: ImageModel[];
  /** 'google' when the list was checked against what Google offers now. */
  source: 'google' | 'fallback';
}

export async function GET() {
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;

  const listed = await listedImageModels();
  const models = offeredModels(listed, { admin: auth.role === 'ADMIN' }).map((model) => ({
    ...model,
    available: true,
  }));
  const body: ImageModelsResponse = { models, source: listed ? 'google' : 'fallback' };
  return NextResponse.json(body);
}
