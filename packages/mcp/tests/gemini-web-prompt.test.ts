import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  geminiPromptDir,
  geminiWebPromptMarkdown,
  writeGeminiWebPrompt,
} from '../src/research/gemini-web-prompt.js';

/**
 * GEM-WEB: when Gemini Deep Research cannot run a question, the brief it would
 * have run is written for the Gemini web app. The prompt must survive verbatim,
 * because a report produced from it has to answer the same contract as the
 * panel's other members, and the `<core_directive>` re-anchor only works last.
 */

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dossier-gemini-web-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const prompt = '<role>analyst</role>\n<core_directive>\nWhat is X?\n</core_directive>';

describe('the Gemini web-app brief', () => {
  it('GEM-WEB-01: carries the prompt verbatim and last, after the reason and the instructions', () => {
    const md = geminiWebPromptMarkdown({
      runId: 'dr_abc',
      question: 'What is X?',
      prompt,
      reason: '429 Your billing account has exceeded its monthly spending cap.',
      at: new Date('2026-10-21T04:00:00Z'),
    });
    expect(md).toContain('> 429 Your billing account has exceeded its monthly spending cap.');
    expect(md).toContain('Deep Research');
    expect(md).toContain('research_import');
    expect(md.trimEnd().endsWith('</core_directive>')).toBe(true);
    expect(md.split('\n---\n')[1]?.trim()).toBe(prompt);
  });

  it('GEM-WEB-02: writes a dated, slugged file that sorts as a list of work', async () => {
    const path = await writeGeminiWebPrompt(dir, {
      runId: 'dr_abc',
      question: "What are Meta's \"Muse\" bots?",
      prompt,
      reason: 'no Gemini credentials',
      at: new Date('2026-10-21T04:00:00Z'),
    });
    expect(path).toBe(join(dir, '2026-10-21-what-are-meta-s-muse-bots-dr_abc.md'));
    expect(await readFile(path, 'utf8')).toContain(prompt);
  });

  it('GEM-WEB-03: defaults under the store and honours the operator override', () => {
    expect(geminiPromptDir('/store')).toBe(join('/store', 'gemini-prompts'));
    expect(geminiPromptDir('/store', '/elsewhere')).toBe('/elsewhere');
  });
});
