import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { headsetApi } from '../services/headset';
import type { HeadsetStatus, QuestCheck } from '../types/headset';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

function lastCheck(check: QuestCheck): string {
  const view = check.view === 'nearby' ? 'nearby parts' : 'whole robot';
  return `${check.median_fps.toFixed(0)} frames per second at the middle, ${check.missed_frame_percent.toFixed(0)}% of frames late, `
    + `${check.draw_calls.toLocaleString()} draw calls, ${view}, on ${check.device}`;
}

function HeadsetAddress({ address }: { address: string }) {
  const [copy, setCopy] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  // The status response validates the HTTPS URL before it reaches this component.
  const url = new URL('/headset', address).href;
  async function copyAddress() {
    setCopy('copying');
    try { await navigator.clipboard.writeText(url); setCopy('copied'); }
    catch { setCopy('failed'); }
  }
  return <div className="headset-address">
    <code>{url}</code>
    <div className="headset-address-actions">
      <Button variant="outline" size="sm" disabled={copy === 'copying'} onClick={() => { void copyAddress(); }}>Copy address</Button>
      <Button variant="ghost" size="sm" asChild><a href={url} target="_blank" rel="noopener noreferrer">Open address</a></Button>
    </div>
    {copy === 'copied' && <p className="sharing-notice" role="status">Headset address copied.</p>}
    {copy === 'failed' && <p className="sharing-notice" role="status">Copy was blocked by the browser. Select and copy the address above.</p>}
  </div>;
}

function Steps({ status, onNewCode, busy }: { status: HeadsetStatus; onNewCode: () => void; busy: boolean }) {
  return <ol className="headset-steps">
    <li>Headset address. Open this full address in Quest Browser on the same Wi-Fi.
      {status.addresses.map(address => <HeadsetAddress key={address} address={address} />)}
      {status.problem && <span role="alert">{status.problem}</span>}</li>
    <li>A browser may say the connection is not private because Debrief uses a local certificate.
      For this exact address, use Advanced or Show details, then continue if the browser offers it.
      A certificate warning means the server was reached. A refused or timed-out connection means it was not.</li>
    <li>{status.pairing
      ? <>Enter the code <strong className="pairing-code" aria-label={`Pairing code ${status.pairing.code}`}>{status.pairing.code}</strong>. It works once, for about {Math.max(1, Math.round(status.pairing.expires_in_seconds / 60))} minutes.</>
      : <>The code has expired. <Button variant="outline" size="sm" disabled={busy} onClick={onNewCode}>Get a new code</Button></>}</li>
  </ol>;
}

/** Shared by the VR home screen and the connection dialog. Access is always enabled explicitly. */
export function HeadsetConnection({ active = true }: { active?: boolean }) {
  const client = useQueryClient();
  const status = useQuery({ queryKey: ['headset'], enabled: active, refetchInterval: active ? 4000 : false, queryFn: ({ signal }) => headsetApi.status(signal) });
  const checks = useQuery({ queryKey: ['headset-checks'], enabled: active, queryFn: ({ signal }) => headsetApi.checks(signal) });
  const update = (value: HeadsetStatus) => client.setQueryData(['headset'], value);
  const enable = useMutation({ mutationFn: headsetApi.enable, onSuccess: update });
  const newCode = useMutation({ mutationFn: headsetApi.newCode, onSuccess: update });
  const disable = useMutation({ mutationFn: headsetApi.disable, onSuccess: update });
  const remove = useMutation({ mutationFn: headsetApi.remove, onSuccess: () => { void client.invalidateQueries({ queryKey: ['headset'] }); } });
  const error = enable.error ?? newCode.error ?? disable.error ?? remove.error ?? status.error;
  const busy = enable.isPending || newCode.isPending || disable.isPending;
  const latest = checks.data?.[0];
  return <div className="headset-connection">
      <p className="sharing-notice">This page is computer setup. Its 127.0.0.1 or localhost address only works on this computer. Keep Debrief running while you use the headset.</p>
      {status.isPending && active && <p role="status">Checking headset access...</p>}
      {error && <ErrorNotice error={error} title="Headset access could not be changed" />}
      {status.data && <section className="settings-section" aria-label="Headset access">
        {status.data.enabled
          ? <>
            <Steps status={status.data} busy={busy} onNewCode={() => newCode.mutate()} />
            <p className="sharing-notice">A paired headset can review saved reports and your robot CAD. Uploads and AI setup stay on this computer.
              Pair only on a network you trust, such as your own hotspot.</p>
            <Button variant="outline" disabled={busy} onClick={() => disable.mutate()}>Turn off headset access</Button>
          </>
          : <>
            <p>Headset access is off. Connect a Meta Quest on the same Wi-Fi to review your robot in VR.</p>
            <p className="sharing-notice">If your computer asks to allow incoming connections, choose Allow.</p>
            <Button disabled={busy} onClick={() => enable.mutate()}>Turn on headset access</Button>
          </>}
      </section>}
      {status.data && status.data.devices.length > 0 && <details className="headset-details"><summary>Paired headsets</summary><section className="settings-section" aria-label="Paired headsets">
        <ul className="headset-devices">{status.data.devices.map(device => <li key={device.id}>
          <span>{device.name}<small>Last used {new Date(device.last_seen_at).toLocaleString()}</small></span>
          <Button variant="ghost" size="sm" aria-label={`Remove ${device.name}`} disabled={remove.isPending} onClick={() => remove.mutate(device.id)}>Remove</Button>
        </li>)}</ul>
      </section></details>}
      {latest && <details className="headset-details"><summary>Latest headset check</summary><section className="settings-section" aria-label="Latest headset check">
        <p className="sharing-notice">{lastCheck(latest)}. Measured by the page itself, so it supports but does not replace the headset's own performance tools.</p>
      </section></details>}
    </div>;
}

export function HeadsetAccess({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="settings-dialog">
      <DialogHeader><DialogTitle>Use a headset</DialogTitle>
        <DialogDescription>Review your robot in VR on a Meta Quest on the same Wi-Fi. The headset connects to this computer.</DialogDescription></DialogHeader>
      <HeadsetConnection active={open} />
    </DialogContent>
  </Dialog>;
}
