import * as React from "react";
import { cn } from "@/lib/utils";

export function Container({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mx-auto w-full max-w-[1280px] px-4 sm:px-6 lg:px-8", className)} {...props} />;
}

interface SectionProps extends React.HTMLAttributes<HTMLElement> {
  eyebrow?: string;
  title?: string;
  description?: string;
  action?: React.ReactNode;
}

/** Page section with calm, consistent spacing (32px mobile → 48px desktop) and a normal-size heading. */
export function Section({ eyebrow, title, description, action, className, children, ...props }: SectionProps) {
  const headingId = title ? `${props.id ?? title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-heading` : undefined;
  return (
    <section aria-labelledby={headingId} className={cn("py-8 lg:py-12", className)} {...props}>
      <Container>
        {title && (
          <div className="mb-5 flex flex-col gap-3 md:mb-6 md:flex-row md:items-end md:justify-between">
            <div className="max-w-2xl">
              {eyebrow && (
                <p className="mb-1 text-sm font-semibold text-primary">{eyebrow}</p>
              )}
              <h2 id={headingId} className="text-2xl font-bold md:text-3xl">
                {title}
              </h2>
              {description && <p className="mt-2 text-muted">{description}</p>}
            </div>
            {action}
          </div>
        )}
        {children}
      </Container>
    </section>
  );
}
