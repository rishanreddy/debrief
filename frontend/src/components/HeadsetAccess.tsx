import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { headsetApi } from '../services/headset';
import type { HeadsetStatus, QuestCheck, UsbStatus } from '../types/headset';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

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

const DEVELOPER_MODE = 'https://developers.meta.com/horizon/documentation/native/android/mobile-device-setup/';
const WINDOWS_DRIVER = 'https://developers.meta.com/horizon/downloads/package/oculus-adb-drivers/';
const CHOICE = 'robodiag.headset-connection';
type Way = 'usb' | 'wifi';

function savedWay(): Way | null {
  try { const value = localStorage.getItem(CHOICE); return value === 'usb' || value === 'wifi' ? value : null; }
  catch { return null; }
}

/** What to do while no headset on the cable is ready. */
function UsbHelp({ devices }: { devices: UsbStatus['devices'] }) {
  if (devices.some(device => device.state === 'unauthorized')) return <p role="status">
    Put on your headset and choose <strong>Allow</strong> when it asks about USB debugging. Tick <strong>Always allow from this computer</strong>.</p>;
  if (devices.some(device => device.state === 'no_permission')) return <p role="status">
    This computer is blocking the headset. On Linux, add the Android USB rules, then plug it in again.{' '}
    <a className="underline" href="https://developer.android.com/studio/run/device" target="_blank" rel="noreferrer">How to add the rules</a></p>;
  if (devices.some(device => device.state === 'offline')) return <p role="status">The headset is not responding. Unplug it and plug it in again.</p>;
  return <>
    <p role="status">Looking for your headset...</p>
    <ol className="headset-steps">
      <li>Once for each headset, turn on developer mode in the Meta Horizon app on your phone.{' '}
        <a className="underline" href={DEVELOPER_MODE} target="_blank" rel="noreferrer">How to turn it on</a></li>
      <li>Plug the headset into this computer. Use a USB cable that carries data, not only power.</li>
      <li>Put the headset on and allow USB debugging.</li>
    </ol>
    {navigator.userAgent.includes('Windows') && <p className="sharing-notice">If the headset never appears, install{' '}
      <a className="underline" href={WINDOWS_DRIVER} target="_blank" rel="noreferrer">Meta's USB driver</a> and plug it in again.</p>}
  </>;
}

function UsbConnect({ active, reportId, on, onOpened }: { active: boolean; reportId: string | null; on: boolean; onOpened: () => void }) {
  const client = useQueryClient();
  const usb = useQuery({ queryKey: ['headset-usb'], enabled: active, refetchInterval: active ? 2500 : false,
    queryFn: ({ signal }) => headsetApi.usb(signal) });
  const open = useMutation({ mutationFn: (serial: string) => headsetApi.openUsb(serial, reportId),
    onSuccess: value => { client.setQueryData(['headset-usb'], value); onOpened(); } });
  if (usb.error) return <ErrorNotice error={usb.error} title="USB could not be checked" onRetry={() => { void usb.refetch(); }} />;
  if (!usb.data) return <p role="status">Looking for your headset...</p>;
  if (!usb.data.available) return <p role="status">This copy of Debrief cannot use USB. Connect over Wi-Fi instead.</p>;
  const ready = usb.data.devices.filter(device => device.state === 'ready');
  return <>
    {usb.data.problem && <p role="alert">{usb.data.problem}</p>}
    {open.error && <ErrorNotice error={open.error} title="Debrief could not be opened on the headset" />}
    {ready.length === 0 && !usb.data.problem && <UsbHelp devices={usb.data.devices} />}
    {ready.map(device => {
      const connected = on && usb.data.connected === device.serial;
      return <div className="headset-cable" key={device.serial}>
        <p role="status">{connected
          ? <>Debrief is open on your <strong>{device.name}</strong>. Put it on{reportId ? ', then select Enter VR' : ', choose a report, then select Enter VR'}. Keep the cable plugged in.</>
          : <><strong>{device.name}</strong> is plugged in.</>}</p>
        <Button variant={connected ? 'outline' : 'default'} disabled={open.isPending} onClick={() => open.mutate(device.serial)}>
          {open.isPending ? 'Opening...' : connected ? 'Open again' : 'Open on headset'}</Button>
      </div>;
    })}
    <p className="sharing-notice">No Wi-Fi and no certificate warning, so it also works where team Wi-Fi is not allowed.</p>
  </>;
}

/** Point a headset that already has Debrief open at the report on this screen. */
function ShowOnHeadset({ reportId }: { reportId: string }) {
  const show = useMutation({ mutationFn: headsetApi.show });
  return <div className="headset-cable">
    <Button variant="outline" disabled={show.isPending} onClick={() => show.mutate(reportId)}>Show this report on the headset</Button>
    {show.data && <p role="status">{show.data.watching
      ? 'Sent. The headset switches in a few seconds.'
      : 'No headset has Debrief open right now. Open it there, then press this again.'}</p>}
    {show.error && <ErrorNotice error={show.error} title="The report could not be sent" />}
  </div>;
}

/** Shared by the VR home screen and a report. Access is always enabled explicitly. */
export function HeadsetConnection({ active = true, reportId = null }: { active?: boolean; reportId?: string | null }) {
  const client = useQueryClient();
  const status = useQuery({ queryKey: ['headset'], enabled: active, refetchInterval: active ? 4000 : false, queryFn: ({ signal }) => headsetApi.status(signal) });
  const checks = useQuery({ queryKey: ['headset-checks'], enabled: active, queryFn: ({ signal }) => headsetApi.checks(signal) });
  const [chosen, setChosen] = useState<Way | null>(savedWay);
  const update = (value: HeadsetStatus) => client.setQueryData(['headset'], value);
  const enable = useMutation({ mutationFn: headsetApi.enable, onSuccess: update });
  const newCode = useMutation({ mutationFn: headsetApi.newCode, onSuccess: update });
  const disable = useMutation({ mutationFn: headsetApi.disable, onSuccess: value => {
    update(value); void client.invalidateQueries({ queryKey: ['headset-usb'] });
  } });
  const remove = useMutation({ mutationFn: headsetApi.remove, onSuccess: () => { void client.invalidateQueries({ queryKey: ['headset'] }); } });
  const error = enable.error ?? newCode.error ?? disable.error ?? remove.error ?? status.error;
  const busy = enable.isPending || newCode.isPending || disable.isPending;
  const latest = checks.data?.[0];
  // USB comes first; someone who already has Wi-Fi access on is shown where its code is.
  const way: Way = chosen ?? (status.data?.enabled && !status.data.usb ? 'wifi' : 'usb');
  const on = Boolean(status.data?.enabled || status.data?.usb);
  function choose(value: string) {
    if (value !== 'usb' && value !== 'wifi') return;
    setChosen(value);
    try { localStorage.setItem(CHOICE, value); } catch { /* The choice still applies for this visit. */ }
  }
  return <div className="headset-connection">
      {status.isPending && active && <p role="status">Checking headset access...</p>}
      {error && <ErrorNotice error={error} title="Headset access could not be changed" />}
      {status.data && <section className="settings-section" aria-label="Headset access">
        <Tabs value={way} onValueChange={choose}>
          <TabsList aria-label="How to connect">
            <TabsTrigger value="usb">USB cable (recommended)</TabsTrigger>
            <TabsTrigger value="wifi">Wi-Fi</TabsTrigger>
          </TabsList>
          <TabsContent value="usb" className="headset-way">
            <UsbConnect active={active && way === 'usb'} reportId={reportId} on={status.data.usb}
              onOpened={() => { void client.invalidateQueries({ queryKey: ['headset'] }); }} />
          </TabsContent>
          <TabsContent value="wifi" className="headset-way">
            {status.data.enabled
              ? <>
                <p className="sharing-notice">This page is computer setup. Its 127.0.0.1 or localhost address only works on this computer. Keep Debrief running while you use the headset.</p>
                <Steps status={status.data} busy={busy} onNewCode={() => newCode.mutate()} />
                <p className="sharing-notice">Pair only on a network you trust. FRC event rules limit team Wi-Fi, so check them and use the USB cable at competitions.</p>
              </>
              : <>
                <p>Connect a Meta Quest on the same Wi-Fi, with no cable.</p>
                <p className="sharing-notice">If your computer asks to allow incoming connections, choose Allow.</p>
                <Button disabled={busy} onClick={() => enable.mutate()}>Turn on headset access</Button>
              </>}
          </TabsContent>
        </Tabs>
        {on && reportId && <ShowOnHeadset reportId={reportId} />}
        {on && <>
          <p className="sharing-notice">A paired headset can review saved reports and your robot CAD. Uploads and AI setup stay on this computer.</p>
          <Button variant="outline" disabled={busy} onClick={() => disable.mutate()}>Turn off headset access</Button>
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
