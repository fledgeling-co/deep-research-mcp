import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Dossier Admin',
  description: 'Support and abuse console',
  // A support console must never be indexed, and `robots.txt` is a request
  // rather than a control. Every route is behind `proxy.ts` anyway; this is the
  // belt to that pair of braces.
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
