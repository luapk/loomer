'use client';

import { useState, useRef, useEffect } from 'react';
import { Download, ChevronDown } from 'lucide-react';

interface Props {
  storyboardId: string;
}

const LAYOUTS: { key: string; label: string; hint: string }[] = [
  { key: 'shooting', label: 'Shooting board', hint: 'A grid with framing and lenses' },
  { key: 'treatment', label: 'Treatment', hint: 'One frame a page, with the story' },
  { key: 'client', label: 'Client boards', hint: 'Just frames and captions' },
  { key: 'lookbook', label: 'Look book', hint: 'The look, plus your cast' },
];

export function ExportMenu({ storyboardId }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 h-8 px-3.5 rounded-full border border-stone-200 bg-white text-[13px] font-semibold text-stone-950 hover:border-stone-950 active:scale-[0.97] transition-[border-color,transform] duration-200"
      >
        <Download className="h-3.5 w-3.5" />
        Export PDF
        <ChevronDown className="h-3 w-3 text-stone-400" />
      </button>

      {open && (
        <div className="absolute left-0 top-10 z-50 w-64 rounded-2xl border border-black/[0.06] bg-white shadow-2xl py-1.5 animate-pop origin-top-left">
          {LAYOUTS.map((l) => (
            <button
              key={l.key}
              type="button"
              onClick={() => {
                setOpen(false);
                window.open(`/api/storyboard/${storyboardId}/pdf?layout=${l.key}`, '_blank');
              }}
              className="w-full text-left px-4 py-2.5 hover:bg-stone-900/[0.05] transition-colors"
            >
              <span className="block text-sm font-bold text-stone-950">{l.label}</span>
              <span className="block text-xs font-medium text-stone-500 mt-0.5">{l.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
