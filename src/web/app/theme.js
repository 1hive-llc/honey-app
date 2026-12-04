// Run before stylesheets so the first paint uses the selected theme.
try {
  const choice = localStorage.getItem('honey-theme');
  document.documentElement.dataset.theme = choice === 'light' || choice === 'dark'
    ? choice : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
} catch { /* The in-page settings still work when storage is disabled. */ }
