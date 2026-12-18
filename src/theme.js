// Applied before the stylesheet parses to prevent theme flash.
// The media query reflects the window's effective appearance: the system
// theme, or the explicit نهاري/ليلي override the backend sets natively.
(function () {
  var mq = window.matchMedia('(prefers-color-scheme: dark)');
  var apply = function () {
    document.documentElement.dataset.appearance = mq.matches ? 'dark' : 'light';
  };
  apply();
  mq.addEventListener('change', apply);
  // Hidden windows (the panel) can miss change events — repaint on focus.
  window.addEventListener('focus', apply);
})();

// The interface language (i18n-contract.md §1), set before the first paint
// as the appearance is: the last language this Mac's windows were told
// (js/i18n.js keeps `raff.language` current, and switches it live on
// `language-changed`). Arabic until told otherwise.
(function () {
  var lang = 'ar';
  try {
    if (window.localStorage.getItem('raff.language') === 'en') lang = 'en';
  } catch (e) {
    // No storage on this page: Arabic, until the settings say.
  }
  document.documentElement.setAttribute('lang', lang);
  document.documentElement.setAttribute('dir', lang === 'en' ? 'ltr' : 'rtl');
})();
