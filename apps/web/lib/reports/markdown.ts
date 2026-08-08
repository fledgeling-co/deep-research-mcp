// markdown-it 15 ships its own types: the default export is a callable class
// wrapper (a value) and `MarkdownIt` is a separate named TYPE export, so the
// instance type has to be imported explicitly. The `@types/markdown-it@14`
// shim that used to cover this is removed — with both present the older
// hand-written types won and `attrGet`'s v15 signature did not typecheck.
import MarkdownItCtor, { type MarkdownIt } from 'markdown-it';

// Spec A2. The report's HTML artifact is produced by an LLM-driven pipeline and
// uploaded by a client, which makes it untrusted input (CP §1, trust boundary).
// The public page therefore renders the MARKDOWN with raw HTML disabled and
// never the uploaded HTML — the HTML stays downloadable as a sandboxed
// attachment, which is what the brief actually asked for.
//
// `html: false` makes markdown-it escape any embedded HTML rather than pass it
// through, so there is no tag-stripping heuristic here to get wrong.

const SAFE_SCHEMES = ['http:', 'https:', 'mailto:'];

function isSafeLink(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith('#')) return true; // in-document citation anchors
  if (trimmed.startsWith('/')) return false; // no same-origin navigation from report prose
  try {
    return SAFE_SCHEMES.includes(new URL(trimmed).protocol);
  } catch {
    return false; // unparseable is not a link we are willing to render
  }
}

function createRenderer(): MarkdownIt {
  const md = new MarkdownItCtor({
    html: false,
    linkify: false,
    typographer: false,
    breaks: false,
  });
  // Narrower than markdown-it's default, which permits more than a public
  // document needs. Anything rejected here renders as plain text, not as a link.
  md.validateLink = isSafeLink;

  const defaultLinkOpen =
    md.renderer.rules.link_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    // v15 types `attrGet` as `string | number | null`; normalise before use.
    const href = String(token?.attrGet('href') ?? '');
    if (token && !href.startsWith('#')) {
      // A public document links out to strangers' sites: no referrer, no
      // window.opener, no ranking signal.
      token.attrSet('rel', 'nofollow noopener noreferrer');
      token.attrSet('target', '_blank');
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  return md;
}

let renderer: MarkdownIt | undefined;
/** Render report markdown to HTML that cannot execute script on our origin. */
export function renderReportMarkdown(markdown: string): string {
  renderer ??= createRenderer();
  return renderer.render(markdown);
}
