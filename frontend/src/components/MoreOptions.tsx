import { useState, type ReactNode } from 'react';

export type MoreState = { open: boolean; onOpenChange: (open: boolean) => void };

/** The open state lives in a parent that outlasts a changing report, so the row stays as the person left it. */
export function useMoreState(): MoreState {
  const [open, onOpenChange] = useState(false);
  return { open, onOpenChange };
}

/** Everything that is not the issue, its place on the robot, or what to check lives behind one quiet row. */
export function MoreOptions({ state, children }: { state: MoreState; children: ReactNode }) {
  return <details className="more-options" open={state.open} onToggle={event => state.onOpenChange(event.currentTarget.open)}>
    <summary>More options</summary><div className="more-options-body">{children}</div></details>;
}

/** A titled group inside More options. The title is the label the journeys and the person look for. */
export function OptionSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="option-section"><h3>{title}</h3>{children}</section>;
}
