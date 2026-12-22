import { Check } from "lucide-react"
import { cn } from "cn"

export interface StepItem {
  id: string
  label: string
}

/**
 * A numbered path through a task. Steps before the current one are done unless the caller says
 * otherwise. A step a person may return to is a button; one that is not ready yet is plain text.
 */
function Stepper<T extends string>({
  steps,
  current,
  label = "Steps",
  done,
  selectable = [],
  onSelect,
  className,
}: {
  steps: readonly (StepItem & { id: T })[]
  current: T
  label?: string
  /** The steps actually completed. Without it, every step before the current one counts. */
  done?: readonly T[]
  selectable?: readonly T[]
  onSelect?: (id: T) => void
  className?: string
}) {
  const position = steps.findIndex(step => step.id === current)
  return (
    <nav data-slot="stepper" aria-label={label} className={cn("w-full", className)}>
      <ol className="flex items-center gap-2">
        {steps.map((step, index) => {
          const state = index === position ? "current"
            : index < position && (!done || done.includes(step.id)) ? "done" : "upcoming"
          const content = (
            <>
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-6 flex-none place-items-center rounded-full border text-[0.8125rem] font-semibold tabular-nums",
                  state === "current" && "border-primary bg-primary text-primary-foreground",
                  state === "done" && "border-border-strong bg-transparent text-foreground",
                  state === "upcoming" && "border-border bg-transparent text-muted-foreground"
                )}
              >
                {state === "done" ? <Check className="size-3.5" /> : index + 1}
              </span>
              <span
                data-slot="step-label"
                className={cn(
                  "text-[0.9375rem] whitespace-nowrap",
                  state === "current" ? "font-semibold text-foreground" : "font-medium text-muted-foreground max-md:sr-only"
                )}
              >
                {step.label}
              </span>
            </>
          )
          const active = onSelect && state !== "current" && selectable.includes(step.id)
          return (
            <li key={step.id} data-state={state} className={cn("flex min-w-0 items-center gap-2", index > 0 && "flex-1")}>
              {index > 0 && (
                <span
                  aria-hidden="true"
                  className={cn("h-px min-w-3 flex-1", index <= position ? "bg-border-strong" : "bg-border")}
                />
              )}
              {active ? (
                <button
                  type="button"
                  className="-m-1 flex items-center gap-2 rounded-md border-0 bg-transparent p-1 hover:bg-muted"
                  onClick={() => onSelect(step.id)}
                >
                  {content}
                </button>
              ) : (
                <span aria-current={state === "current" ? "step" : undefined} className="flex items-center gap-2">
                  {content}
                </span>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

export { Stepper }
