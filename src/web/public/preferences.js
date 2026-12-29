// Apply before loading styles so a saved dark theme never flashes white.
(() => {
  const root = document.documentElement;
  function read(name) {
    try {
      return localStorage.getItem('stormic.' + name) || window.desktopAppearance?.[name];
    } catch { return window.desktopAppearance?.[name]; }
  }
  if (read('language') === 'en') root.lang = 'en';
  if (read('theme') === 'dark') root.dataset.theme = 'dark';
})();
