import { useEffect } from 'react';
import { Dashboard } from './components/Dashboard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HeadsetPage } from './components/HeadsetPage';
import { preloadRobotViewer } from './components/LazyRobotViewer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

// Returning to the window must not refetch every screen's data at once. Changes arrive through the
// person's own actions and the polling of work that is running.
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 3000, refetchOnWindowFocus: false } } });

/** Fetch the 3D engine once the first screen has appeared and the browser has nothing else to do. */
function useViewerPreload() {
  useEffect(() => {
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(preloadRobotViewer, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(preloadRobotViewer, 1500);
    return () => window.clearTimeout(id);
  }, []);
}

export default function App() {
  useViewerPreload();
  useEffect(() => {
    // Desktop sign-in finishes in the system browser. Refresh active AI panels on return.
    if (!navigator.userAgent.includes('Electron/')) return;
    function refreshAI() {
      void queryClient.invalidateQueries({ queryKey: ['ai-default'] });
      void queryClient.invalidateQueries({ queryKey: ['ai-connections'] });
    }
    window.addEventListener('focus', refreshAI);
    return () => window.removeEventListener('focus', refreshAI);
  }, []);
  return <ErrorBoundary><QueryClientProvider client={queryClient}><BrowserRouter>
    <Routes><Route path="/headset" element={<HeadsetPage />} /><Route path="*" element={<Dashboard />} /></Routes>
  </BrowserRouter></QueryClientProvider></ErrorBoundary>;
}
