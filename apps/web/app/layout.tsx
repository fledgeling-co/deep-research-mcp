import type { Metadata } from 'next';
import { Analytics } from '@vercel/analytics/next';
import { FONT_FACE_CSS, FONT_PRELOADS } from '@/lib/fonts.generated';
import './globals.css';

export const metadata: Metadata = {
  title: 'Dossier',
  description: 'Deep research control plane for macOS, iPhone, iPad and the web',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/*
          The three faces, self-hosted. Inline rather than a stylesheet link: it is
          ~2 KB and a separate request for the rules that decide what the first
          paint looks like is a round trip spent on nothing. The files themselves
          are content-hashed and served immutable (next.config.ts).

          Nothing here reaches a third party. Every one of these used to come from
          fonts.googleapis.com, which announced every reader of a published report
          to Google in order to render our own typography — DOS-reports flagged it,
          DOS-typefaces closed it.

          `FONT_FACE_CSS` is a build-time constant emitted by
          scripts/build-fonts.mjs from a fixed table of families and hashed
          filenames. No request data, no user input and no report content reaches
          it, which is what makes the inline write here a static asset rather than
          an injection surface.
        */}
        {FONT_PRELOADS.map((href) => (
          <link key={href} rel="preload" as="font" type="font/woff2" href={href} crossOrigin="" />
        ))}
        <style dangerouslySetInnerHTML={{ __html: FONT_FACE_CSS }} />
      </head>
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
