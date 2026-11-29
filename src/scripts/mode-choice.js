// Settings: the reader's light or dark choice (system, light or dark), kept per browser.
// theme-boot.js applies the stored mode before first paint and theme-toggle.js flips it from the top bar; this keeps
// the radios in step with both, and lets "System" go back to following prefers-color-scheme.
const root = document.documentElement;
const system = matchMedia('(prefers-color-scheme: dark)');

function stored() {
  try {
    const value = localStorage.getItem('cairn-mode');
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch { return 'system'; }
}

function reflect(choice) {
  for (const input of document.querySelectorAll('input[data-mode-value]')) input.checked = input.value === choice;
}

function apply(choice) {
  root.dataset.mode = choice === 'system' ? (system.matches ? 'dark' : 'light') : choice;
  reflect(choice);
  // The top-bar toggle re-reads the stored choice and its label.
  document.dispatchEvent(new CustomEvent('cairn-mode-change', { detail: { source: 'choice' } }));
}

reflect(stored());
for (const input of document.querySelectorAll('input[data-mode-value]')) {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    try {
      if (input.value === 'system') localStorage.removeItem('cairn-mode');
      else localStorage.setItem('cairn-mode', input.value);
    } catch { /* The current page still follows the choice. */ }
    apply(input.value);
  });
}
// The top-bar toggle changed the mode on this page.
document.addEventListener('cairn-mode-change', (event) => {
  if (event.detail?.source !== 'choice') reflect(stored());
});
// Another tab changed it (a null key means its storage was cleared).
addEventListener('storage', (event) => {
  if (event.key === null || event.key === 'cairn-mode') apply(stored());
});
