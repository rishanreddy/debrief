import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Headset, Lock, Monitor } from 'lucide-react';
import { Link } from 'react-router-dom';
import { headsetApi } from '../services/headset';
import { HeadsetConnection } from './HeadsetAccess';
import { Button } from './ui/button';

/** The computer prepares the data and connects the headset. Review happens in VR by default. */
export function HeadsetHome({ needs, pending = false }: { needs: string | null; pending?: boolean }) {
  const headset = useQuery({ queryKey: ['headset'], queryFn: ({ signal }) => headsetApi.status(signal) });
  // Access that is already on stays reachable, so it can always be turned off again.
  const locked = !headset.data?.enabled && (pending || needs !== null);
  const needsRobot = needs === 'Add your robot model first';
  return <main id="main-content" tabIndex={-1} className="workspace vr-home">
    <div className="workspace-heading"><div className="workspace-title">
      <h1>Headset workspace</h1>
      <p>Inspect your robot and review log findings in VR.</p>
    </div></div>
    {locked ? (pending ? <p role="status">Checking what is ready for the headset...</p>
      : <section className="vr-locked" aria-labelledby="vr-locked-title">
        <Lock aria-hidden="true" />
        <h2 id="vr-locked-title">Not ready for VR yet</h2>
        <p>{needs}. The headset shows your checked logs on your robot model, so both come first.</p>
        <Button asChild><Link to={needsRobot ? '/?view=settings&section=robot' : '/?view=logs'}>
          {needsRobot ? 'Add your robot model' : 'Check a log'}<ArrowRight data-icon="inline-end" /></Link></Button>
      </section>)
      : <div className="vr-home-layout">
        <section className="vr-home-connect" aria-labelledby="connect-headset-title">
          <h2 id="connect-headset-title"><Headset aria-hidden="true" />Connect your headset</h2>
          <HeadsetConnection />
        </section>
        <section className="vr-home-prepare" aria-labelledby="prepare-vr-title">
          <h2 id="prepare-vr-title">Prepare a report</h2>
          <p>Every log you check on this computer is saved for your headset, with its findings on your robot.</p>
          <Button variant="outline" asChild><Link to="/?view=logs">Choose a robot log<ArrowRight data-icon="inline-end" /></Link></Button>
          <p className="log-hint">In the headset, choose a saved report and select Enter VR. You can also send a report from its page on this computer. Use the controllers to browse reports, inspect parts, and read the evidence.</p>
          <Button variant="ghost" asChild><Link to="/headset">Preview on this computer<ArrowRight data-icon="inline-end" /></Link></Button>
        </section>
      </div>}
    <p className="vr-computer-option"><Monitor aria-hidden="true" /><span>Prefer a screen? <Link to="/?view=logs">View on computer</Link></span></p>
  </main>;
}
