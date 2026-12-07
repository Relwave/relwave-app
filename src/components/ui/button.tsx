import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "control-focus inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md text-[12.5px] font-[480] transition-colors duration-150 motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-50 aria-invalid:border aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "border border-action bg-action text-action-foreground hover:bg-[var(--action-hover)] active:bg-[var(--action-pressed)]",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90 active:bg-destructive/85",
        outline:
          "border border-control-border bg-transparent text-foreground hover:bg-accent active:bg-pressed",
        secondary: "bg-secondary text-secondary-foreground hover:bg-accent active:bg-pressed",
        ghost: "hover:bg-accent hover:text-accent-foreground active:bg-pressed",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-control px-3",
        sm: "h-compact gap-1.5 px-2.5 text-xs",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-control",
        "icon-sm": "size-compact",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot : "button";

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
