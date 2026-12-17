import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { IBM_Plex_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono', display: 'swap' });
// The UI typeface; JetBrains Mono is for code and memory values.
const stage = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-stage', display: 'swap' });

export const metadata: Metadata = {
  title: 'CodeCraft',
  description: 'Step through C code and watch memory change.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${mono.variable} ${stage.variable}`}>
      <body>{children}</body>
    </html>
  );
}
