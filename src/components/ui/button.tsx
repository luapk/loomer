'use client';

import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/src/lib/utils';

const buttonVariants = cva(
  // Depth, colour and the press come from the key classes in app/globals.css.
  'inline-flex items-center justify-center gap-2 whitespace-nowrap font-extrabold tracking-[-0.01em] ' +
    'disabled:pointer-events-none ' +
    // An arrow or chevron at the end of a label leans forward on hover.
    '[&>svg:last-child:not(:first-child)]:transition-transform [&>svg:last-child:not(:first-child)]:duration-200 hover:[&>svg:last-child:not(:first-child)]:translate-x-0.5',
  {
    variants: {
      variant: {
        default: 'key-ink',
        secondary: 'key',
        // The quieter choice beside a key: sunk, not raised.
        well: 'key-well',
        ghost:
          'text-stone-600 hover:bg-stone-900/[0.06] hover:text-stone-900 transition-colors duration-200 disabled:opacity-40',
        destructive: 'key !text-red-700',
      },
      size: {
        default: 'h-11 px-5 text-sm rounded-key',
        sm: 'h-9 px-3.5 text-[13px] rounded-key-sm',
        lg: 'h-14 px-6 text-base rounded-[calc(var(--r-key)+4px)]',
        icon: 'h-11 w-11 rounded-key',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };
