import type { Metadata } from 'next';
import Image from 'next/image';
import { Manrope, Instrument_Serif, JetBrains_Mono } from 'next/font/google';
import './globals.css';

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
    <html lang="en" className={`${sans.variable} ${serif.variable} ${mono.variable}`}>
      <body className="min-h-screen">
        <div className="min-h-screen flex flex-col">
          <header className="sticky top-0 z-10 bg-white border-b border-black/[0.06] px-4 sm:px-6 py-3">
            <div className="max-w-5xl mx-auto flex items-center justify-between">
              <a href="/" className="flex items-center transition-opacity duration-200 hover:opacity-60">
                <Image
                  src="/loomer-logo.png"
                  alt="Loomer"
                  width={911}
                  height={443}
                  className="h-9 sm:h-12 w-auto brightness-[1.04]"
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
