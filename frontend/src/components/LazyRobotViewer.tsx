import { Component, lazy, Suspense, type ComponentProps, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { Button } from './ui/button';

// The 3D engine is most of the app's code, and only the robot screens use it. Loading it on demand
// lets every other screen appear at once, and `preloadRobotViewer` fetches it while the person is busy
// reading, so the robot appears without a wait.
const load = () => import('./RobotViewer');
const Viewer = lazy(() => load().then(module => ({ default: module.RobotViewer })));

export function preloadRobotViewer(): void { void load().catch(() => { /* The viewer shows its own load error. */ }); }

/** The viewer's own loading panel, in the same place and size, so nothing jumps when it arrives. */
export function PreparingRobot() {
  return <section className="viewer-panel panel" aria-label="Robot workspace">
    <div className="viewer-stage"><div className="viewer-state" role="status"><LoaderCircle size={30} className="animate-spin" aria-hidden="true" />
      <h3>Preparing your robot</h3><p>Loading the 3D view...</p></div></div></section>;
}

class ViewerBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="viewer-panel panel" aria-label="Robot workspace">
      <div className="viewer-stage"><div className="viewer-state">
        <div role="alert"><h3>The 3D view could not load</h3><p>Reload this page to try again.</p></div>
        <Button variant="outline" onClick={() => window.location.reload()}>Reload page</Button>
      </div></div>
    </section>;
  }
}

export function RobotViewer(props: ComponentProps<typeof Viewer>) {
  return <ViewerBoundary><Suspense fallback={<PreparingRobot />}><Viewer {...props} /></Suspense></ViewerBoundary>;
}
