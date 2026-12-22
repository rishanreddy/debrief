/**
 * What the window shows while the server starts: the Debrief mark, drawn once, then a ping on its
 * finding balloon. It is laid out like the app's own first screen (frontend/src/styles/boot.css),
 * so the app takes its place without a jump. Self-contained: it loads nothing from anywhere.
 */
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Debrief</title>
<style>
  :root { color-scheme: light dark; --ease: cubic-bezier(0.22, 1, 0.36, 1); --primary: light-dark(#2453d6, #5b8cff); }
  body { margin: 0; min-height: 100vh; box-sizing: border-box; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 4px; padding: 24px; text-align: center;
    font: 16px/1.5 system-ui, sans-serif; background: light-dark(#f7f7f8, #0b0b0c); color: light-dark(#0a0a0b, #f4f4f5); }
  p { margin: 0; }
  .mark { position: relative; width: 64px; height: 64px; margin-bottom: 12px; border-radius: 15px; box-shadow: 0 0 0 1px light-dark(transparent, rgb(244 244 245 / 0.14)); }
  .mark svg { display: block; }
  .mark::after { content: ''; position: absolute; left: 40.5px; top: 8.5px; width: 17px; height: 17px; box-sizing: border-box;
    border: 2px solid var(--primary); border-radius: 50%; opacity: 0; animation: ping 1.6s var(--ease) 1s infinite; }
  .line { stroke-dasharray: 1 2; animation: draw 500ms var(--ease) backwards; }
  .side { animation-delay: 90ms; }
  .front { animation-delay: 180ms; }
  .leader { animation-delay: 350ms; }
  .balloon { transform-origin: 49px 17px; animation: pop 350ms var(--ease) 550ms backwards; }
  .name { font-size: 1.125rem; font-weight: 600; }
  .status, .slow { font-size: 0.875rem; color: light-dark(#5f5f68, #a1a1aa); }
  .slow { position: fixed; bottom: 32px; left: 24px; right: 24px; visibility: hidden; animation: appear 400ms 8s forwards; }
  @keyframes draw { from { stroke-dashoffset: 1.01; fill-opacity: 0; opacity: 0; } }
  @keyframes pop { from { opacity: 0; transform: scale(0.4); } }
  @keyframes ping { from { opacity: 0.8; transform: scale(1); } 70%, to { opacity: 0; transform: scale(2.2); } }
  @keyframes appear { to { visibility: visible; } }
  @media (prefers-reduced-motion: reduce) {
    .mark::after, .line, .balloon { animation: none; }
    .slow { animation-duration: 1ms; }
  }
</style>
</head>
<body>
  <div class="mark" aria-hidden="true">
    <svg viewBox="0 0 64 64" width="64" height="64">
      <rect width="64" height="64" rx="15" fill="#0b0b0d"/>
      <g stroke="#f4f4f5" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" fill="none">
        <path class="line" pathLength="1" d="M27 22 41 30 27 38 13 30Z" fill="#ffffff" fill-opacity=".16"/>
        <path class="line side" pathLength="1" d="M13 30 27 38V53L13 45Z" fill="#ffffff" fill-opacity=".07"/>
        <path class="line front" pathLength="1" d="M27 38 41 30V45L27 53Z"/>
        <path class="line leader" pathLength="1" d="M41 30 46.5 21.5" stroke="#5b8cff"/>
      </g>
      <g class="balloon">
        <circle cx="49" cy="17" r="8.5" fill="#3b6ff5" stroke="#0b0b0d" stroke-width="2.5"/>
        <circle cx="49" cy="17" r="2.6" fill="#ffffff"/>
      </g>
    </svg>
  </div>
  <p class="name">Debrief</p>
  <p class="status" role="status">Starting…</p>
  <p class="slow" role="status">The first start after installing or updating can take a minute.</p>
</body>
</html>`;

export const SPLASH_URL = `data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`;
