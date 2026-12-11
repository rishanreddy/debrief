import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import App from './App';

const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing.');
// A-Frame owns its imperative scene lifecycle. Keep one scene per mounted viewer.
createRoot(root).render(<App />);
