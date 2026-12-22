/**
 * The one thing the app may ask of its desktop window: to match the chosen light or dark theme,
 * so the title bar, menus, and the next starting screen agree with the page.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('debriefDesktop', {
  setTheme: (theme: string) => ipcRenderer.send('debrief:theme', theme),
});
