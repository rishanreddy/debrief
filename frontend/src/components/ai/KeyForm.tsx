import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Eye, EyeOff } from 'lucide-react';
import { analysisApi } from '../../services/analysis';
import { useAIActions } from '../../hooks/useAI';
import { KEY_INFO, KEY_PROVIDERS, providerNames, type KeyProvider } from '../../lib/aiProviders';
import { SHARING } from '../ReviewSetup';
import { ErrorNotice } from '../ErrorNotice';
import { Button } from '../ui/button';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet } from '../ui/field';
import { Input } from '../ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '../ui/input-group';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';

function schemaFor(provider: KeyProvider, label: string) {
  return z.object({ api_key: z.string().trim(), endpoint: z.string().trim() }).superRefine((value, context) => {
    if (provider !== 'compatible' && !value.api_key) context.addIssue({ code: 'custom', path: ['api_key'], message: `Paste the key you copied from ${label}.` });
    if (provider === 'compatible') {
      const address = z.url().safeParse(value.endpoint);
      if (!address.success || !/^https?:\/\//.test(value.endpoint)) context.addIssue({ code: 'custom', path: ['endpoint'], message: 'Enter the full address, starting with https:// (or http:// for a server on this computer).' });
    }
  });
}

/** Connect with a key from OpenAI, Claude, Gemini, OpenRouter, or any server that works like OpenAI. */
export function KeyForm({ provider, onProvider, onConnected }: { provider: KeyProvider; onProvider: (provider: KeyProvider) => void; onConnected: () => void }) {
  const client = useQueryClient();
  const actions = useAIActions();
  const [visible, setVisible] = useState(false);
  const info = KEY_INFO[provider];
  const schema = useMemo(() => schemaFor(provider, info.label), [provider, info.label]);
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { api_key: '', endpoint: '' } });
  const connect = useMutation({
    // Saving beside the sharing notice is the person's permission to review logs with this service.
    mutationFn: (value: z.infer<typeof schema>) => analysisApi.connect({ name: providerNames[provider], provider, api_key: value.api_key || null,
      endpoint: provider === 'compatible' ? value.endpoint || null : null, allow_review: true }),
    onSuccess: result => { form.resetField('api_key'); actions.accept(result); onConnected(); },
    onError: () => { void client.invalidateQueries({ queryKey: ['ai-default'] }); void client.invalidateQueries({ queryKey: ['ai-connections'] }); },
  });
  const keyError = form.formState.errors.api_key;
  const endpointError = form.formState.errors.endpoint;
  function choose(next: KeyProvider) {
    form.reset({ api_key: '', endpoint: '' }); setVisible(false); connect.reset(); onProvider(next);
  }
  return <form noValidate className="flex min-w-0 flex-col gap-5" onSubmit={form.handleSubmit(value => connect.mutate(value))}>
    <FieldSet disabled={connect.isPending} aria-busy={connect.isPending}><FieldGroup>
      <Field><FieldLabel id="key-service">Which service is the key from?</FieldLabel>
        <ToggleGroup type="single" variant="outline" spacing={1} className="flex-wrap" aria-labelledby="key-service" value={provider} onValueChange={value => { if (value) choose(value as KeyProvider); }}>
          {KEY_PROVIDERS.map(id => <ToggleGroupItem key={id} value={id} className="transition-none! data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">{KEY_INFO[id].label}</ToggleGroupItem>)}
        </ToggleGroup>
        <FieldDescription id="key-service-help">{info.help}{info.url && <> <a className="underline" href={info.url} target="_blank" rel="noreferrer">Get a key</a></>}</FieldDescription></Field>
      {provider === 'compatible' && <Field data-invalid={Boolean(endpointError)}><FieldLabel htmlFor="connection-endpoint">Server address</FieldLabel>
        <Input id="connection-endpoint" type="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="https://your-server.example/v1"
          aria-describedby={endpointError ? 'connection-endpoint-error' : undefined} aria-invalid={Boolean(endpointError)} {...form.register('endpoint')} />
        <FieldError id="connection-endpoint-error" errors={[endpointError]} /></Field>}
      <Field data-invalid={Boolean(keyError)}><FieldLabel htmlFor="connection-key">API key{provider === 'compatible' ? ' (only if the server asks for one)' : ''}</FieldLabel>
        <InputGroup><InputGroupInput id="connection-key" type={visible ? 'text' : 'password'} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          aria-describedby={`connection-key-help${keyError ? ' connection-key-error' : ''}`} aria-invalid={Boolean(keyError)} {...form.register('api_key')} />
          <InputGroupAddon align="inline-end"><InputGroupButton aria-label={visible ? 'Hide API key' : 'Show API key'} aria-controls="connection-key" aria-pressed={visible} size="icon-sm" onClick={() => setVisible(value => !value)}>{visible ? <EyeOff /> : <Eye />}</InputGroupButton></InputGroupAddon></InputGroup>
        <FieldDescription id="connection-key-help">Saved in this computer’s protected keychain. We check it before saving. No robot logs are sent.</FieldDescription>
        <FieldError id="connection-key-error" errors={[keyError]} /></Field>
      <p className="text-sm text-muted-foreground">{SHARING}</p>
      <div><Button type="submit" disabled={connect.isPending}>{connect.isPending ? 'Checking the key...' : 'Connect'}</Button></div>
    </FieldGroup></FieldSet>
    {connect.error && <ErrorNotice error={connect.error} title="This key could not be used" />}
  </form>;
}
