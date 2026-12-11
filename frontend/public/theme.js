// Runs before the page paints, so a chosen light or dark theme never flashes the other one.
(function () {
  try {
    var saved = localStorage.getItem('robodiag.theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved);
  } catch (error) { /* The system setting applies. */ }
})();
