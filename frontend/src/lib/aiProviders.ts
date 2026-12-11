import type { AIConnection } from '../types/analysis';

export const providerNames: Record<AIConnection['provider'], string> = {
  openai: 'OpenAI', anthropic: 'Claude', gemini: 'Google Gemini', openrouter: 'OpenRouter', ollama: 'Ollama on this computer',
  compatible: 'Other server', chatgpt_plan: 'ChatGPT', opencode: 'OpenCode',
};

export type KeyProvider = 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'compatible';

/** The services someone can connect with a key, in the order they are offered. */
export const KEY_PROVIDERS: KeyProvider[] = ['openai', 'anthropic', 'gemini', 'openrouter', 'compatible'];

export const KEY_INFO: Record<KeyProvider, { label: string; help: string; url: string | null }> = {
  openai: { label: 'OpenAI', help: 'A key from your OpenAI API account. API billing is separate from a ChatGPT subscription.', url: 'https://platform.openai.com/api-keys' },
  anthropic: { label: 'Claude', help: 'A key from the Anthropic console. A Claude Pro or Max subscription does not include API use.', url: 'https://platform.claude.com/settings/keys' },
  gemini: { label: 'Gemini', help: 'A key from Google AI Studio. Your Google account’s limits apply.', url: 'https://aistudio.google.com/apikey' },
  openrouter: { label: 'OpenRouter', help: 'A key from your OpenRouter account. It reaches many models, including free ones.', url: 'https://openrouter.ai/settings/keys' },
  compatible: { label: 'Other server', help: 'Any server that works like OpenAI, such as LM Studio or a school server. Leave the key blank if it needs none.', url: null },
};
