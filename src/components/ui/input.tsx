import * as React from "react";

import { cn } from "@/lib/utils";

function Input({
  className,
  type,
  autoComplete = "off",
  spellCheck = false,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      autoComplete={autoComplete}
      spellCheck={spellCheck}
      data-slot="input"
      className={cn(
        "control-focus h-control w-full min-w-0 rounded-md border border-control-border bg-background px-2.5 py-1 text-ui text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground transition-colors motion-reduce:transition-none focus-visible:border-ring aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 file:inline-flex file:border-0 file:bg-transparent file:text-ui file:font-medium file:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
