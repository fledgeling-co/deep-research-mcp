import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A paste-ready brief for the Gemini web app, written whenever Gemini Deep
 * Research cannot run the question itself.
 *
 * The API and the subscription are separate doors to the same agent. On
 * 21 Oct 2026 every Gemini member of three panels died on
 * `429 Your billing account has exceeded its monthly spending cap`, while the
 * owner's Gemini subscription could still run Deep Research by hand. Without
 * this the brief Dossier had already engineered was thrown away and somebody had
 * to rewrite it; with it, the same prompt is one paste away, and
 * `research_import` brings the result back as an ordinary run.
 *
 * The prompt is written VERBATIM. It is the brief the API would have received,
 * so a report produced from it answers the same contract as the panel's other
 * members, and the anti-drift `<core_directive>` stays last.
 */

export interface GeminiWebPromptInput {
  /** The run this stands in for, when there is one. */
  readonly runId?: string;
  readonly question: string;
  /** The engineered brief, exactly as the API would have been sent it. */
  readonly prompt: string;
  /** Why the API could not take it, in the provider's own words where possible. */
  readonly reason: string;
  readonly at?: Date;
}

/** Where the files go: operator-set, or under the store. Never agent-set. */
export function geminiPromptDir(storeDir: string, override?: string): string {
  return override && override.length > 0 ? override : join(storeDir, 'gemini-prompts');
}

export function geminiWebPromptMarkdown(input: GeminiWebPromptInput): string {
  const at = (input.at ?? new Date()).toISOString();
  return [
    `# Gemini Deep Research brief${input.runId ? ` for \`${input.runId}\`` : ''}`,
    '',
    `Written ${at} because Gemini Deep Research could not run this through the API:`,
    '',
    `> ${firstLines(input.reason).replace(/\n/g, '\n> ')}`,
    '',
    '1. Open gemini.google.com, choose **Deep Research**, and paste everything below the line.',
    '2. Check that the research plan Gemini proposes covers the core directive, then start it.',
    '3. When it finishes, export it to Docs or copy it as Markdown, and bring it back with',
    `   \`research_import { question, markdown }\`${input.runId ? `, tagging it with \`${input.runId}\`` : ''}, so it reads, greps and citation-checks like any other run.`,
    '',
    `Question: ${input.question.replace(/\s+/g, ' ').trim()}`,
    '',
    '---',
    '',
    input.prompt.trim(),
    '',
  ].join('\n');
}

/**
 * Write the brief and return its path. The file name sorts by date and carries
 * a slug of the question, so a directory of these reads as a list of work.
 */
export async function writeGeminiWebPrompt(dir: string, input: GeminiWebPromptInput): Promise<string> {
  const at = input.at ?? new Date();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const name = `${at.toISOString().slice(0, 10)}-${slug(input.question)}${input.runId ? `-${input.runId}` : ''}.md`;
  const path = join(dir, name);
  await writeFile(path, geminiWebPromptMarkdown({ ...input, at }), { mode: 0o600 });
  return path;
}

/** The sentence a tool appends when it has written one. */
export function geminiWebPromptNote(path: string): string {
  return (
    `A paste-ready brief for the Gemini web app is at ${path}. ` +
    'Run it there with Deep Research, then `research_import` the result.'
  );
}

function slug(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return s.length > 0 ? s : 'research';
}

function firstLines(text: string): string {
  return text.split('\n').filter((l) => l.trim().length > 0).slice(0, 3).join('\n').slice(0, 600);
}
