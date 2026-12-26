'use client';

import { useEffect } from 'react';
import * as Sentry from '@sentry/nextjs';

/**
 * Catches render errors in the root layout — the one class of failure that
 * never reaches the server SDK. Must render its own <html>/<body>.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', background: '#f3f2ef', color: '#0b0b0c' }}>
        <div style={{ maxWidth: 480, margin: '18vh auto', padding: '0 24px' }}>
          <h1 style={{ fontSize: 40, fontWeight: 800, letterSpacing: '-0.04em', lineHeight: 1, margin: 0 }}>Well, that broke.</h1>
          <p style={{ fontSize: 15, lineHeight: 1.6, color: '#57534e' }}>
            We&rsquo;ve been told about it. Your boards are safe, and a reload usually fixes it.
          </p>
          <a
            href="/list"
            style={{
              display: 'inline-block', marginTop: 8, background: '#0b0b0c', color: '#fff',
              padding: '12px 22px', borderRadius: 999, textDecoration: 'none', fontSize: 14, fontWeight: 600,
              fontFamily: 'system-ui, sans-serif',
            }}
          >
            Back to your boards
          </a>
        </div>
      </body>
    </html>
  );
}
