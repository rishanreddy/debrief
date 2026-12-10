import { createRoot } from 'react-dom/client';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles.css';
import App from './App';

const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing.');
// A-Frame owns its imperative scene lifecycle. Keep one scene per mounted viewer.
createRoot(root).render(<App />);
