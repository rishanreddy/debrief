import { useCallback, useEffect, useRef, useState } from 'react';
import { HttpAgent, type Message, type Tool } from '@ag-ui/client';
import { z } from 'zod';

/** The page tool the agent can call: highlight one part of the team's robot. */
const SHOW_ON_ROBOT: Tool = {
  name: 'show_on_robot',
  description: 'Highlight one part of the team’s robot in the 3D view.',
  parameters: {
    type: 'object',
    properties: { part_id: { type: 'string' }, name: { type: 'string' }, node_id: { type: ['integer', 'null'] } },
    required: ['part_id', 'name'],
  },
};
const shownSchema = z.object({ part_id: z.string(), name: z.string(), node_id: z.number().int().nonnegative().nullable().optional() });
export type ShownPart = z.infer<typeof shownSchema>;
export interface AskTurn { id: string; role: 'user' | 'assistant'; content: string; shown: ShownPart[] }

function turns(messages: readonly Message[]): AskTurn[] {
  return messages.flatMap(message => {
    if ((message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string' || !message.content) return [];
    const calls = message.role === 'assistant' ? message.toolCalls ?? [] : [];
    const shown = calls.filter(call => call.function.name === SHOW_ON_ROBOT.name).flatMap(call => {
      try { const parsed = shownSchema.safeParse(JSON.parse(call.function.arguments)); return parsed.success ? [parsed.data] : []; }
      catch { return []; }
    });
    return [{ id: message.id, role: message.role, content: message.content, shown }];
  });
}

/**
 * A conversation about one finding, as an AG-UI agent. The finding travels as the run's state,
 * the conversation as its messages, and the page offers one tool, show_on_robot, which the agent
 * calls to highlight a part. A new finding starts a new conversation.
 */
export function useAskAgent(sessionId: string, reportId: string, findingId: string | undefined, onShow: (part: ShownPart) => void) {
  const agent = useRef<HttpAgent | null>(null);
  const show = useRef(onShow);
  show.current = onShow;
  const [conversation, setConversation] = useState<AskTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stopping a question rejects its request; that is not an error to report.
  const stopped = useRef(false);
  useEffect(() => {
    agent.current = findingId ? new HttpAgent({ url: `/api/v1/sessions/${sessionId}/ask`, threadId: `${reportId}:${findingId}` }) : null;
    setConversation([]); setError(null); setBusy(false);
    return () => { agent.current?.abortRun(); agent.current = null; };
  }, [sessionId, reportId, findingId]);

  const ask = useCallback(async (question: string) => {
    const current = agent.current;
    if (!current || !findingId || !question.trim()) return;
    current.setState({ report_id: reportId, finding_id: findingId });
    current.addMessage({ id: crypto.randomUUID(), role: 'user', content: question.trim() });
    setConversation(turns(current.messages)); setBusy(true); setError(null);
    stopped.current = false;
    let failed = false;
    try {
      await current.runAgent({ tools: [SHOW_ON_ROBOT] }, {
        onMessagesChanged: ({ messages }) => { if (agent.current === current) setConversation(turns(messages)); },
        onToolCallEndEvent: ({ toolCallName, toolCallArgs }) => {
          const part = shownSchema.safeParse(toolCallArgs);
          if (toolCallName === SHOW_ON_ROBOT.name && part.success && agent.current === current) show.current(part.data);
        },
        onRunErrorEvent: ({ event }) => { failed = true; if (agent.current === current) setError(event.message); },
      });
      // Each page tool the agent called has run; its result joins the conversation, as the protocol expects.
      const answered = new Set(current.messages.flatMap(message => message.role === 'tool' ? [message.toolCallId] : []));
      current.addMessages(current.messages.flatMap(message => message.role === 'assistant' ? message.toolCalls ?? [] : [])
        .filter(call => !answered.has(call.id))
        .map(call => ({ id: crypto.randomUUID(), role: 'tool' as const, toolCallId: call.id, content: 'Shown on the robot.' })));
    } catch {
      if (!failed && !stopped.current && agent.current === current) setError('The question could not be sent. Check that Debrief is still running, then try again.');
    } finally {
      if (agent.current === current) setBusy(false);
    }
  }, [findingId, reportId]);

  const stop = useCallback(() => { stopped.current = true; agent.current?.abortRun(); setBusy(false); }, []);
  return { conversation, busy, error, ask, stop };
}
