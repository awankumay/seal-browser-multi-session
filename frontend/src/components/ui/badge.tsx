import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-medium [&>svg]:size-3',
  {
    variants: {
      variant: {
        outline: 'text-foreground',
        overlay: 'border-transparent bg-background/85 text-foreground',
        secondary: 'border-transparent bg-muted text-muted-foreground',
      },
    },
    defaultVariants: { variant: 'outline' },
  },
);

function Badge({ className, variant, ...props }: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
