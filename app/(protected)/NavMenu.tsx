'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Menu, X, FilmIcon, HelpCircle, CreditCard, Palette, LogOut } from 'lucide-react';
import { THEME_CHOICES, followDevice, readThemeChoice, saveThemeChoice, type ThemeChoice } from '@/src/lib/theme';

const ITEMS = [
  { href: '/list', label: 'Projects', icon: FilmIcon },
  { href: '/?how=1', label: 'How it works', icon: HelpCircle },
  { href: '/billing', label: 'Billing', icon: CreditCard },
  { href: '/styles', label: 'Styles', icon: Palette },
] as const;

export function NavMenu({ email, isAdmin }: { email: string; isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  // Light, dark, or follow the device. Read after mount: the server cannot
  // know what this browser has stored, and the page itself is already themed
  // by the boot script in <head>.
  const [theme, setTheme] = useState<ThemeChoice | null>(null);
  const themeRef = useRef<ThemeChoice>('system');
  useEffect(() => {
    const stored = readThemeChoice();
    themeRef.current = stored;
    setTheme(stored);
    return followDevice(() => themeRef.current);
  }, []);
  function chooseTheme(choice: ThemeChoice) {
    themeRef.current = choice;
    setTheme(choice);
    saveThemeChoice(choice);
  }

  // Balance is fetched when the menu opens, so it's current each time rather
  // than stale from page load.
  useEffect(() => {
    if (!open || isAdmin) return;
    fetch('/api/credits')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { balance?: number } | null) => {
        if (data && typeof data.balance === 'number') setBalance(data.balance);
      })
      .catch(() => { /* the menu still works without it */ });
  }, [open, isAdmin]);

  // Close on outside click and on Escape.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={panelRef} className="fixed top-4 right-4 z-50">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={open ? 'Close menu' : 'Open menu'}
        aria-expanded={open}
        className="key h-11 w-11 rounded-key flex items-center justify-center"
      >
        {open ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
      </button>

      {open && (
        <div className="menu-sheet absolute right-0 mt-2 w-64 rounded-card overflow-hidden animate-pop origin-top-right">
          <div className="px-4 py-3 border-b border-line">
            <p className="text-[13px] font-bold text-stone-950 truncate">{email}</p>
            <p className="text-xs font-medium text-stone-500 mt-0.5 tabular-nums">
              {isAdmin
                ? 'Admin · nothing charged'
                : balance === null ? 'One moment…' : `${balance} credits`}
            </p>
          </div>

          <nav className="py-1">
            {ITEMS.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                onClick={() => setOpen(false)}
                className="flex items-center gap-3 px-4 py-2.5 text-sm font-bold text-stone-900 hover:bg-stone-900/[0.05] transition-colors"
              >
                <Icon className="h-4 w-4 text-stone-950" strokeWidth={2.2} />
                {label}
              </Link>
            ))}
          </nav>

          <div className="border-t border-line px-4 py-3">
            <p className="eyebrow mb-2" id="theme-label">Appearance</p>
            <div className="seg flex" role="radiogroup" aria-labelledby="theme-label" data-testid="theme-switch">
              {THEME_CHOICES.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={theme === value}
                  onClick={() => chooseTheme(value)}
                  data-testid={`theme-${value}`}
                  className="seg-item h-8 flex-1 text-[13px] font-bold"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-line py-1">
            <button
              type="button"
              onClick={async () => {
                await fetch('/api/auth/logout', { method: 'POST' });
                setOpen(false);
                router.push('/login');
                router.refresh();
              }}
              className="w-full flex items-center gap-3 px-4 py-2.5 text-sm font-bold text-stone-500 hover:bg-stone-900/[0.05] hover:text-stone-950 transition-colors"
            >
              <LogOut className="h-4 w-4 text-stone-400" />
              Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
