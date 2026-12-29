'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { OfferedModel } from '@/src/lib/image-models';
import { typicalBoardCost, TYPICAL_BOARD } from '@/src/lib/board-cost';

/**
 * Chooses the image model. A laid-out list that opens in place, instead of the
 * browser's own menu, which on a phone ran each model's name, description and
 * price together as one wrapped sentence.
 *
 * Each row is three things kept apart: the name, a quieter line about it, and
 * the price on the right where prices can be compared down the column.
 */
export function ModelPicker({
  models,
  value,
  onChange,
  disabled = false,
}: {
  models: OfferedModel[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();

  const current = models.find((m) => m.id === value) ?? models[0];

  // Close on a click or tap anywhere else.
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  // Opening puts the keyboard on the list, at the model in use.
  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, models.findIndex((m) => m.id === value)));
    list.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [open]);

  if (!current) return null;

  const choose = (id: string) => {
    onChange(id);
    setOpen(false);
    button.current?.focus();
  };

  const onListKey = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive((i) => Math.min(models.length - 1, i + 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (event.key === 'Home') { event.preventDefault(); setActive(0); }
    else if (event.key === 'End') { event.preventDefault(); setActive(models.length - 1); }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); const m = models[active]; if (m) choose(m.id); }
    else if (event.key === 'Escape') { event.preventDefault(); setOpen(false); button.current?.focus(); }
    else if (event.key === 'Tab') setOpen(false);
  };

  return (
    // One box that opens in place. A floating menu was painted over by the
    // cards beneath it, and on a phone it ran off the screen.
    <div
      ref={root}
      className={`overflow-hidden rounded-2xl border bg-white transition-[border-color,box-shadow] duration-200 sm:max-w-md ${
        open ? 'border-stone-900 shadow-[0_18px_40px_-28px_rgba(11,11,12,0.45)]' : 'border-stone-200 hover:border-stone-300'
      }`}
    >
      <button
        ref={button}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        data-testid="image-model"
        data-value={current.id}
        className="flex w-full items-center gap-3 px-4 py-3 text-left focus-visible:bg-stone-900/[0.03] focus-visible:outline-none disabled:opacity-50"
      >
        <ModelText model={current} />
        <Price credits={current.credits} />
        <ChevronDown className={`h-4 w-4 flex-shrink-0 text-stone-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="border-t border-stone-100">
          <ul
            ref={list}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-label="Image model"
            aria-activedescendant={`${listId}-${active}`}
            onKeyDown={onListKey}
            className="p-1.5 focus:outline-none"
          >
            {models.map((model, index) => {
              const selected = model.id === current.id;
              return (
                <li
                  key={model.id}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={selected}
                  data-testid={`image-model-option-${model.id}`}
                  onClick={() => choose(model.id)}
                  onPointerMove={() => setActive(index)}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2.5 ${index === active ? 'bg-stone-900/[0.05]' : ''}`}
                >
                  <span className={`flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full ${selected ? 'bg-stone-950 text-white' : 'shadow-[inset_0_0_0_1.5px_rgba(11,11,12,0.18)]'}`}>
                    {selected && <Check className="h-3 w-3" strokeWidth={3} />}
                  </span>
                  <ModelText model={model} />
                  <Price credits={model.credits} />
                </li>
              );
            })}
          </ul>
          <ModelFooter model={models[active] ?? current} base={models[0] ?? current} />
        </div>
      )}
    </div>
  );
}

/** The name, a "New" mark where it applies, and one quiet line about the model. */
function ModelText({ model }: { model: OfferedModel }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2">
        <span className="truncate text-[14px] font-bold tracking-tight text-stone-950">{model.label}</span>
        {model.badge && (
          <span className="flex-shrink-0 rounded-full bg-stone-950 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-white">{model.badge}</span>
        )}
        {model.isNew && (
          <span className="flex-shrink-0 rounded-full bg-amber-200 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-amber-950">New</span>
        )}
      </span>
      <span className="block truncate text-[12px] font-medium text-stone-500">{model.description}</span>
    </span>
  );
}

/**
 * What the model under the pointer means for a whole board: its price, and
 * how many reference pictures a frame can carry. The second is the practical
 * difference between tiers, since a frame with more of the cast in it than
 * the model can carry has to leave someone's reference out.
 */
function ModelFooter({ model, base }: { model: OfferedModel; base: OfferedModel }) {
  const board = typicalBoardCost(model.credits);
  const more = model.references > base.references;
  return (
    <p className="num border-t border-stone-100 px-4 py-2.5 text-[11px] font-medium leading-relaxed text-stone-500" data-testid="image-model-footer">
      {model.credits} {model.credits === 1 ? 'credit' : 'credits'} a picture,{' '}
      <span className="font-bold text-stone-950">about {board} for a {TYPICAL_BOARD.seconds}-second board</span>, writing included.
      {' '}Holds {model.references} references a frame{more ? `, ${model.references - base.references} more than ${base.label}, so more of your cast keeps its look.` : '.'}
    </p>
  );
}

/** The price, in a soft lozenge so the column of them lines up. */
function Price({ credits }: { credits: number }) {
  return (
    <span className="disc disc-soft num h-6 flex-shrink-0 px-2.5 text-[11px] font-bold">
      {credits} {credits === 1 ? 'credit' : 'credits'}
    </span>
  );
}
