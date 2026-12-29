import * as React from 'react';
import { cn } from '@/src/lib/utils';

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...props }, ref) => {
    return (
      <textarea
        className={cn(
          'flex min-h-[120px] w-full rounded-card border border-stone-200 bg-white px-4 py-3 text-sm text-stone-900 placeholder:text-stone-400 hover:border-stone-300 focus-visible:border-stone-900 focus-visible:shadow-[0_0_0_4px_rgba(11,11,12,0.06)] disabled:cursor-not-allowed disabled:opacity-50 resize-y transition-[border-color,box-shadow] duration-200',
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);
Textarea.displayName = 'Textarea';

export { Textarea };
