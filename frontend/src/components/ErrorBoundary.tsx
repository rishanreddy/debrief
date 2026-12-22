import { Component, type ReactNode } from 'react';
import { Button } from './ui/button';

/** A screen that cannot draw says so and offers a way back, instead of leaving the window blank. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return <main id="main-content" tabIndex={-1} className="workspace crash-screen">
      <div role="alert"><h1>This screen stopped working</h1><p>Your saved logs and robot are safe. Reload to carry on.</p></div>
      <Button onClick={() => window.location.reload()}>Reload</Button>
    </main>;
  }
}
