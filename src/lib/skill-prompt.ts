/**
 * Loads the storyboard skill as a system prompt.
 *
 * The skill is the thinking layer and is never modified (PROJECT_BRIEF §3.1).
 * Every writing request — the plan, each group of shots — sends it whole and
 * byte-identical, which is also what lets the prompt cache serve it.
 */
import { readFile, readdir } from 'fs/promises';
import { join } from 'path';

const SKILL_DIR = join(process.cwd(), 'skills', 'storyboard');

let cached: string | null = null;

export async function loadSkill(): Promise<string> {
  if (cached !== null) return cached;

  let skillMd: string;
  try {
    skillMd = await readFile(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  } catch {
    throw new Error(
      'Storyboard skill not found at skills/storyboard/SKILL.md. ' +
        'Add the skill files to the skills/ directory before generating storyboards.',
    );
  }

  const parts = [skillMd];
  try {
    // Sorted: readdir order is filesystem-dependent, and any change in the
    // order of the references changes the prompt's bytes and misses the cache.
    const refs = (await readdir(join(SKILL_DIR, 'references')))
      .filter((f) => f.endsWith('.md'))
      .sort();
    for (const file of refs) {
      const content = await readFile(join(SKILL_DIR, 'references', file), 'utf-8');
      parts.push(`\n\n---\n\n## Reference: ${file}\n\n${content}`);
    }
  } catch {
    // references/ directory is optional
  }

  cached = parts.join('');
  return cached;
}
