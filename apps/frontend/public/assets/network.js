// Bounded, read-only status refresh; never renew a lease from a page visit.
const network = document.getElementById('network');
if (network?.dataset.pending === 'yes') {
  let remaining = 3;
  async function refresh() {
    try {
      const response = await fetch('/network_status', {
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) return;
      const data = await response.json();
      if (typeof data.message !== 'string') return;
      network.textContent = data.message;
      if (data.status === 'pending' && --remaining > 0) setTimeout(refresh, 3000);
    } catch {
      /* Keep previous observation; no mutation or retry storm. */
    }
  }
  setTimeout(refresh, 3000);
}
