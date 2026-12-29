'use client';

import { useState, FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/src/components/ui/button';
import { Suspense } from 'react';

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get('next') ?? '/';

  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [needsInvite, setNeedsInvite] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError('');

    const endpoint = mode === 'signin' ? '/api/auth/login' : '/api/auth/signup';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        mode === 'signup'
          ? { email, password, inviteCode: inviteCode || undefined }
          : { email, password },
      ),
    });

    if (res.ok) {
      router.push(next);
      router.refresh();
    } else {
      const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (data.code === 'INVITE_REQUIRED') setNeedsInvite(true);
      setError(data.error ?? (mode === 'signin' ? 'Sign in failed.' : 'Sign up failed.'));
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="glass rounded-panel p-8 sm:p-10 animate-pop">
          <h1 className="display text-4xl text-stone-900">
            {mode === 'signin' ? <>Welcome <span className="accent-serif">back.</span></> : <>Let&rsquo;s get you <span className="accent-serif">rolling.</span></>}
          </h1>
          <p className="text-sm text-stone-500 mt-3 mb-8">
            {mode === 'signin' ? 'Sign in to pick up where you left off.' : 'Script in, storyboard out. It takes a minute.'}
          </p>

          <form onSubmit={(e) => { void handleSubmit(e); }} className="space-y-4">
            <input
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-card border border-stone-200 bg-white px-4 py-3 text-sm font-medium text-stone-900 placeholder:text-stone-400 placeholder:font-normal hover:border-stone-300 focus:border-stone-900 focus:shadow-[0_0_0_4px_rgba(11,11,12,0.06)] focus:outline-none transition-[border-color,box-shadow] duration-200"
              autoFocus
              autoComplete="email"
              required
            />
            <input
              type="password"
              placeholder={mode === 'signup' ? 'Password (min 8 characters)' : 'Password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-card border border-stone-200 bg-white px-4 py-3 text-sm font-medium text-stone-900 placeholder:text-stone-400 placeholder:font-normal hover:border-stone-300 focus:border-stone-900 focus:shadow-[0_0_0_4px_rgba(11,11,12,0.06)] focus:outline-none transition-[border-color,box-shadow] duration-200"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              minLength={mode === 'signup' ? 8 : undefined}
              required
            />
            {mode === 'signup' && needsInvite && (
              <input
                type="text"
                placeholder="Invite code"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                className="w-full rounded-card border border-stone-200 bg-white px-4 py-3 text-sm font-medium text-stone-900 placeholder:text-stone-400 placeholder:font-normal hover:border-stone-300 focus:border-stone-900 focus:shadow-[0_0_0_4px_rgba(11,11,12,0.06)] focus:outline-none transition-[border-color,box-shadow] duration-200"
                required
              />
            )}
            {error && <p className="text-sm text-red-600">{error}</p>}
            <Button type="submit" size="lg" className="w-full" disabled={loading}>
              {loading
                ? (mode === 'signin' ? 'Signing in…' : 'Creating account…')
                : (mode === 'signin' ? 'Sign in' : 'Create account')}
            </Button>
          </form>

          <button
            type="button"
            onClick={() => { setMode((m) => (m === 'signin' ? 'signup' : 'signin')); setError(''); }}
            className="mt-6 w-full text-center text-[13px] font-semibold text-stone-500 hover:text-stone-900 transition-colors"
          >
            {mode === 'signin'
              ? 'New here? Create an account'
              : 'Got an account? Sign in'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
