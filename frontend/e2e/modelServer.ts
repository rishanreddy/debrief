/** The reply body of an OpenAI-compatible chat server (Ollama's /v1), as the stand-in AIs send it. */
export function chatCompletion(content: string): string {
  return JSON.stringify({
    id: 'chatcmpl-acceptance', object: 'chat.completion', created: 0, model: 'acceptance',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}
