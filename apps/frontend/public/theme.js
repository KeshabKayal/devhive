// Applies a saved theme choice before the first paint, so there is no flash.
// Without a saved choice the page follows the system (CSS color-scheme: light dark).
try {
  var t = localStorage.getItem('devhive.theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
