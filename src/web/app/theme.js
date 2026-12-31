// Run before stylesheets so the first paint uses the selected theme.
try {
  const choice = localStorage.getItem('honey-theme');
  document.documentElement.dataset.theme = choice === 'light' || choice === 'dark'
    ? choice : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
} catch { /* The in-page settings still work when storage is disabled. */ }
// If the app module or one of its imports fails to load, nothing has run and the page would stay a skeleton.
// Offer one calm, manual reload of the same address. Later script failures and rendered pages are left alone.
addEventListener('error', event => {
  const script = event.target, main = document.getElementById('main');
  if (!(script instanceof HTMLScriptElement) || script.type !== 'module' || !/^\/(?:ui\/[a-f0-9]{64}\/)?app\.js$/.test(script.getAttribute('src') || '')) return;
  if (!main?.querySelector('.skeleton') || main.querySelector('.load-failed')) return;
  const box = document.createElement('section'), text = document.createElement('p'), retry = document.createElement('button');
  box.className = 'load-failed'; text.id = 'load-failed-text'; retry.setAttribute('aria-describedby', text.id);
  text.textContent = 'Honey didn’t finish loading. Check your connection, then try again.';
  retry.type = 'button'; retry.className = 'btn btn-primary'; retry.textContent = 'Try again';
  retry.addEventListener('click', () => { retry.disabled = true; location.reload(); }, { once: true });
  box.append(text, retry);
  main.replaceChildren(box);
  retry.focus();
}, true);
