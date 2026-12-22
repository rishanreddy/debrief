// Runs before the page paints, so a chosen light or dark theme never flashes the other one.
(function () {
  var theme = 'system';
  try {
    var saved = localStorage.getItem('robodiag.theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch (error) { /* The system setting applies. */ }
  if (theme !== 'system') document.documentElement.setAttribute('data-theme', theme);
  // The desktop app's window follows the same choice.
  if (window.debriefDesktop) window.debriefDesktop.setTheme(theme);
})();
