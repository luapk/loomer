'use client';

import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/src/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold tracking-[-0.01em] ' +
    'transition-[transform,background-color,border-color,color,box-shadow,opacity] duration-200 ease-out ' +
    'active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40 ' +
    // An arrow or chevron at the end of a label leans forward on hover.
    '[&>svg:last-child:not(:first-child)]:transition-transform [&>svg:last-child:not(:first-child)]:duration-200 hover:[&>svg:last-child:not(:first-child)]:translate-x-0.5',
  {
    variants: {
      variant: {
        default:
          'bg-[#0b0b0c] text-white hover:bg-[#2b2b2e] shadow-[0_8px_20px_-12px_rgba(11,11,12,0.7)] hover:shadow-[0_12px_24px_-12px_rgba(11,11,12,0.75)]',
        secondary:
          'bg-white border border-stone-200 text-stone-900 hover:border-stone-900',
        ghost:
          'text-stone-600 hover:bg-stone-900/[0.06] hover:text-stone-900',
        destructive:
          'bg-white text-red-700 border border-red-200 hover:bg-red-50 hover:border-red-300',
      },
      size: {
        default: 'h-10 px-5 text-sm',
        sm: 'h-8 px-3.5 text-[13px]',
        lg: 'h-12 px-7 text-[15px]',
        icon: 'h-10 w-10',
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
