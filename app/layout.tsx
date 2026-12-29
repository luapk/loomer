import type { Metadata } from 'next';
import Image from 'next/image';
import { Manrope, Instrument_Serif, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { THEME_BOOT_SCRIPT } from '@/src/lib/theme';

// Self-hosted at build time: no request to a font host from the browser, and
// no flash of a fallback face while a stylesheet import resolves.
const sans = Manrope({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });
const serif = Instrument_Serif({
  subsets: ['latin'],
  weight: '400',
  style: ['normal', 'italic'],
  variable: '--font-serif',
  display: 'swap',
});
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono', display: 'swap' });

export const metadata: Metadata = {
  title: 'Loomer',
  description: 'Script in, storyboard out.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The boot script sets data-theme on <html> before React hydrates, so the
    // attribute differs from the server's markup by design.
    <html lang="en" className={`${sans.variable} ${serif.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-screen">
        <div className="min-h-screen flex flex-col">
          <header className="site-header sticky top-0 z-10 px-4 sm:px-6 py-3">
            <div className="max-w-5xl mx-auto flex items-center justify-between">
              <a href="/" className="flex items-center transition-opacity duration-200 hover:opacity-60">
                <Image
                  src="/loomer-logo.png"
                  alt="Loomer"
                  width={911}
                  height={443}
                  className="site-logo h-9 sm:h-12 w-auto"
                  priority
                />
              </a>
              {/* Navigation lives in the burger menu (top right) — see NavMenu. */}
            </div>
          </header>
          <main className="flex-1">
            {children}
          </main>
        </div>
      </body>
    </html>
  );
}
