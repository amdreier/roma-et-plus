// Only the one-time fragment is accepted; no network request and no client storage.
const fragment = window.location.hash.slice(1);
if (window.location.hash) {
  window.history.replaceState(null, '', window.location.pathname);
  if (/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(fragment)) {
    for (const input of document.querySelectorAll('input[name="token"]')) {
      input.value = fragment;
    }
  }
}
