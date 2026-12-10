import { lazy, Suspense, type ComponentProps } from 'react';
import { LoaderCircle } from 'lucide-react';

// The 3D engine is most of the app's code, and only the robot screens use it. Loading it on demand
// lets every other screen appear at once, and `preloadRobotViewer` fetches it while the person is busy
// reading, so the robot appears without a wait.
const load = () => import('./RobotViewer');
const Viewer = lazy(() => load().then(module => ({ default: module.RobotViewer })));

export function preloadRobotViewer(): void { void load(); }

/** The viewer's own loading panel, in the same place and size, so nothing jumps when it arrives. */
function Preparing() {
  return <section className="viewer-panel panel" aria-label="Robot workspace">
    <div className="viewer-stage"><div className="viewer-state" role="status"><LoaderCircle size={30} className="animate-spin" aria-hidden="true" />
      <h3>Preparing your robot</h3><p>Loading the 3D view...</p></div></div></section>;
}

export function RobotViewer(props: ComponentProps<typeof Viewer>) {
  return <Suspense fallback={<Preparing />}><Viewer {...props} /></Suspense>;
}
