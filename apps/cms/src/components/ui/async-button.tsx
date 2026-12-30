"use client";

import { Button, type buttonVariants } from "@marble/ui/components/button";
import { cn } from "@marble/ui/lib/utils";
import type { VariantProps } from "class-variance-authority";
import type * as React from "react";
import type { ReactNode, RefObject } from "react";
import { ButtonLoadingSpinner } from "./loading-spinner";

type AsyncButtonProps = React.ComponentPropsWithRef<"button"> &
  VariantProps<typeof buttonVariants> & {
    /**
     * Whether the button is in a loading state
     */
    isLoading?: boolean;
    /**
     * The button's label. A spinner covers it while loading, so keep it the
     * same in both states: the button takes its width from it.
     */
    children: ReactNode;
    /**
     * Optional ref for the underlying button element
     */
    ref?: RefObject<HTMLButtonElement | null>;
  };

/**
 * A button that swaps its label for a spinner while loading. Both sit in the
 * same grid cell and the label is only faded out, so the button keeps its size
 * and its accessible name.
 */
const AsyncButton = ({
  children,
  isLoading = false,
  disabled,
  variant = "default",
  className,
  ref,
  ...props
}: AsyncButtonProps) => (
  <Button
    aria-busy={isLoading || undefined}
    className={className}
    disabled={disabled || isLoading}
    ref={ref}
    variant={variant}
    {...props}
  >
    <span className="grid place-items-center gap-[inherit]">
      <span
        className={cn(
          "col-start-1 row-start-1 flex items-center justify-center gap-[inherit]",
          isLoading && "opacity-0"
        )}
      >
        {children}
      </span>
      {isLoading && (
        <ButtonLoadingSpinner
          className="col-start-1 row-start-1"
          variant={variant}
        />
      )}
    </span>
  </Button>
);

AsyncButton.displayName = "AsyncButton";

export { AsyncButton, type AsyncButtonProps };
