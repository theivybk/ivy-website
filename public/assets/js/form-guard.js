// Page-side half of the spam protection (the server checks it in server.cjs).
// A form marked data-guarded asks for a single-use token the first time someone
// clicks into it; ivyFormToken() hands it over at submit time, waiting if needed
// so the token is always a few seconds old (a real person takes longer than that).
(function () {
  var current = null; // { token, at }
  var pending = null;
  var MIN_AGE_MS = 3300;
  var MAX_AGE_MS = 20 * 60 * 60 * 1000;

  function fetchToken() {
    if (pending) return pending;
    pending = fetch('/api/form-token', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) { current = { token: d.token || '', at: Date.now() }; })
      .catch(function () { current = { token: '', at: Date.now() }; })
      .then(function () { pending = null; });
    return pending;
  }

  function warm() {
    if (!current || Date.now() - current.at > MAX_AGE_MS) fetchToken();
  }

  document.addEventListener('focusin', function (e) {
    var t = e.target;
    if (t && t.closest && t.closest('form[data-guarded]')) warm();
  });

  window.ivyFormToken = function () {
    var ready = current && Date.now() - current.at <= MAX_AGE_MS ? Promise.resolve() : fetchToken();
    return ready
      .then(function () {
        var wait = Math.max(0, MIN_AGE_MS - (Date.now() - current.at));
        return new Promise(function (resolve) { setTimeout(resolve, wait); });
      })
      .then(function () {
        var token = current.token;
        current = null; // each token is good for one submit
        return token;
      });
  };
})();
