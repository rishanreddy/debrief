/** Shown while the app opens. It matches index.html and the desktop window's starting screen. */
export function BootScreen() {
  return <div className="boot" role="status">
    <span className="boot-mark"><img src="/favicon.svg" alt="" width="64" height="64" /></span>
    <p className="boot-name">Debrief</p>
    <p className="boot-status">Starting…</p>
  </div>;
}
