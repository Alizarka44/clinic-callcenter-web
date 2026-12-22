// Automatic updates for the Android app: when the phone is online, the app opens the latest
// version from the website; with no internet it keeps working from the copy inside the app.
(function () {
  var LIVE = 'https://alizarka44.github.io/clinic-callcenter-web/';
  if (/[?&]app=1/.test(location.search)) { try { sessionStorage.setItem('inApp', '1'); } catch (e) {} }
  var bundled = location.hostname === 'localhost' && !!window.Capacitor;
  if (!bundled || !navigator.onLine) return;
  var ctl = window.AbortController ? new AbortController() : null;
  var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 5000);
  fetch(LIVE + 'version.json?t=' + Date.now(), { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
    .then(function (r) { clearTimeout(timer); if (r.ok) location.replace(LIVE + '?app=1'); })
    .catch(function () { clearTimeout(timer); });
})();
