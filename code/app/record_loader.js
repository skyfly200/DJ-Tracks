/* Record loader: shows a small spinning vinyl record until the app is ready.
   Usage, in <head> after record_loader.css:
     <script src="record_loader.js" data-ready="#app:not([v-cloak])" data-label="Loading DJ Library"></script>
   data-ready is a CSS selector; the loader fades out once an element matches it.
   Call window.recordLoader.done() to hide it by hand. */
(function () {
  var script = document.currentScript;
  var readySel = (script && script.getAttribute('data-ready')) || '';
  var label = (script && script.getAttribute('data-label')) || 'Loading';
  var GIVE_UP_MS = 15000;   // after the window has loaded, never cover the page longer than this
  var el = null, finished = false, observer = null;

  var SVG =
    '<svg viewBox="0 0 64 64" aria-hidden="true">' +
      '<g class="rl-disc">' +
        '<circle cx="32" cy="32" r="30.5" fill="#0b0b14" stroke="#4a4a66" stroke-width="1.5"/>' +
        '<g fill="none" stroke="#2a2a3d" stroke-width="1.2">' +
          '<circle cx="32" cy="32" r="27"/><circle cx="32" cy="32" r="23"/><circle cx="32" cy="32" r="19"/>' +
        '</g>' +
        '<circle cx="32" cy="32" r="12" fill="#ff2e88"/>' +
        // a darker band on the label so the spin is visible
        '<path d="M32 22a10 10 0 0 1 10 10h-3.5A6.5 6.5 0 0 0 32 25.5z" fill="#c21d66"/>' +
        '<circle cx="32" cy="32" r="2.6" fill="#07070d"/>' +
      '</g>' +
      // the light catching the grooves stays put while the disc turns
      '<path d="M32 6a26 26 0 0 1 22.5 13" fill="none" stroke="#00e5ff" stroke-width="2.4" stroke-linecap="round" opacity=".85"/>' +
      '<g class="rl-arm">' +
        '<circle cx="58" cy="6" r="3.2" fill="#2a2a3d" stroke="#9a9ab8" stroke-width="1"/>' +
        '<path d="M58 6 L55 30 L47 40" fill="none" stroke="#9a9ab8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<rect x="43.5" y="38.5" width="6" height="4" rx="1" transform="rotate(-50 46.5 40.5)" fill="#e8e8f5"/>' +
      '</g>' +
    '</svg>';

  function isReady() {
    if (!readySel) return document.readyState === 'complete';
    try { return !!document.querySelector(readySel); } catch (e) { return true; }
  }

  function done() {
    if (finished) return;
    finished = true;
    if (observer) observer.disconnect();
    if (!el) return;
    el.classList.add('is-done');
    el.setAttribute('aria-busy', 'false');
    setTimeout(function () { if (el && el.parentNode) el.parentNode.removeChild(el); }, 400);
  }

  function check() { if (!finished && isReady()) done(); }

  function mount() {
    if (finished || el) return;
    el = document.createElement('div');
    el.className = 'record-loader';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-busy', 'true');
    el.innerHTML = SVG + '<div class="rl-label"></div>';
    el.lastChild.textContent = label;
    var dots = document.createElement('span');
    dots.className = 'rl-dots';
    dots.setAttribute('aria-hidden', 'true');
    dots.innerHTML = '<i>.</i><i>.</i><i>.</i>';
    el.lastChild.appendChild(dots);
    document.body.insertBefore(el, document.body.firstChild);

    observer = new MutationObserver(check);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'v-cloak', 'id'] });
    check();
  }

  // the script runs in <head>, so wait for the parser to create <body> before mounting
  if (document.body) mount();
  else {
    var waitBody = new MutationObserver(function () {
      if (document.body) { waitBody.disconnect(); mount(); }
    });
    waitBody.observe(document.documentElement, { childList: true });
  }

  window.addEventListener('load', function () {
    check();
    setTimeout(done, GIVE_UP_MS);
  });

  window.recordLoader = { done: done };
})();
