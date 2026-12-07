// The page remains the no-script fallback; its shared panel and section list are imported into this native dialog.
import { settingsTabList } from './settings-tab-list.js';

const dialog = document.querySelector('[data-settings-dialog]');
const opener = document.querySelector('[data-settings-open]');

if (dialog && opener && location.pathname.replace(/\/$/u, '') !== '/settings') {
  const body = dialog.querySelector('[data-settings-body]');
  const content = dialog.querySelector('[data-settings-content]');
  const skeleton = dialog.querySelector('[data-settings-skeleton]');
  const error = dialog.querySelector('[data-settings-error]');
  let sequence = 0;
  let writing = false;
  let changed = false;
  // The section the reader last picked stays open across saves and reopening.
  let current = null;
  const glassBox = body.querySelector('[data-glass-choice]');
  const glassLabel = glassBox?.getAttribute('aria-labelledby');

  // Back to the stacked layout: no section list, every section shown (loading, errors, no list from the server).
  const untab = () => {
    body.querySelector(':scope > .settings-nav')?.remove();
    delete body.dataset.settingsTabs;
    if (!glassBox) return;
    glassBox.removeAttribute('id');
    for (const name of ['role', 'tabindex']) glassBox.removeAttribute(name);
    if (glassLabel) glassBox.setAttribute('aria-labelledby', glassLabel);
    glassBox.hidden = false;
  };
  const tab = (nav, imported, focusName) => {
    const lookLink = nav.querySelector('[data-glass-choice-link]');
    if (lookLink) lookLink.hidden = false;
    // A new-tab or middle click opens the section on the Settings page, not the page under the window.
    for (const link of nav.querySelectorAll('ol a')) link.setAttribute('href', `/settings${link.hash}`);
    nav.querySelector('select').id = 'settings-dialog-section';
    nav.querySelector('label[for]')?.setAttribute('for', 'settings-dialog-section');
    body.prepend(nav);
    const tabs = settingsTabList({
      nav,
      panelFor: (id) => (id === 'settings-look' ? glassBox : imported.querySelector(`#${CSS.escape(id)}`)),
      onSelect: ({ id }) => {
        current = id;
        // A newly picked section starts at its top, not where the previous one was scrolled to.
        body.scrollTo({ top: 0, behavior: 'instant' });
      },
    });
    const { sections, saved, error } = tabs;
    const written = focusName === null ? -1 : sections.findIndex(({ panel }) =>
      [...panel.querySelectorAll('form')].some((form) =>
        (form.querySelector('[name="name"]')?.value ?? form.getAttribute('action')) === focusName));
    const index = [error, written, tabs.index(current), saved].find((item) => item !== -1) ?? 0;
    tabs.show(index);
    current = sections[index]?.id ?? null;
    body.dataset.settingsTabs = '';
  };

  const loading = (pending) => {
    skeleton.hidden = !pending;
    body.setAttribute('aria-busy', String(pending));
  };
  const failed = () => {
    untab();
    content.replaceChildren();
    loading(false);
    error.hidden = false;
    if (dialog.open) error.querySelector('a').focus();
  };
  const load = async (url, options = {}, focusName = null) => {
    const id = ++sequence;
    try {
      // no-referrer would send Origin: null on POST, which the write guard correctly rejects.
      const response = await fetch(url, { credentials: 'same-origin', referrerPolicy: 'same-origin', ...options });
      const returned = new URL(response.url);
      if (options.method === 'POST' && response.redirected && returned.pathname === '/settings'
        && returned.searchParams.has('saved')) {
        changed = true;
        if (!dialog.open) return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const panel = page.querySelector('[data-settings-panel]');
      if (!panel) throw new Error('Settings panel missing');
      if (id !== sequence || !dialog.open) return;
      const imported = document.importNode(panel, true);
      for (const form of imported.querySelectorAll('form')) {
        const name = form.querySelector('[name="name"]')?.value;
        const previous = [...content.querySelectorAll('form')].find((item) =>
          item.querySelector('[name="name"]')?.value === name);
        const before = previous?.querySelector('[role="switch"]')?.getAttribute('aria-checked');
        const button = form.querySelector('[role="switch"]');
        if (button && before && before !== button.getAttribute('aria-checked')) button.dataset.settingsFrom = before;
      }
      untab();
      content.replaceChildren(imported);
      const nav = page.querySelector('.settings-nav');
      if (nav) tab(document.importNode(nav, true), imported, focusName);
      loading(false);
      if (focusName) {
        const form = [...content.querySelectorAll('form')].find((item) =>
          (item.querySelector('[name="name"]')?.value ?? item.getAttribute('action')) === focusName);
        form?.querySelector('button[type="submit"]')?.focus();
      }
    } catch {
      if (id === sequence && dialog.open) failed();
    }
  };

  opener.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (dialog.open) return;
    error.hidden = true;
    // A POST already in flight keeps its content and lock if the window is reopened.
    if (!writing) {
      untab();
      content.replaceChildren();
      loading(true);
    }
    dialog.showModal();
    if (!writing) load('/settings');
  });
  dialog.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !content.contains(form)) return;
    event.preventDefault();
    if (writing) return;
    const data = new URLSearchParams(new FormData(form));
    const focusName = form.querySelector('[name="name"]')?.value ?? form.getAttribute('action');
    writing = true;
    error.hidden = true;
    body.setAttribute('aria-busy', 'true');
    for (const button of content.querySelectorAll('button[type="submit"]')) button.disabled = true;
    try {
      // Send once: on any failure the owner gets the page link, never a second native form submission.
      await load(form.action, { method: 'POST', body: data }, focusName);
    } finally {
      writing = false;
      body.setAttribute('aria-busy', 'false');
      // A close during any write waits for its result before refreshing the shell.
      if (changed && !dialog.open) location.reload();
    }
  });
  dialog.querySelector('[data-settings-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (!writing) sequence++;
    opener.focus();
    if (changed && !writing) location.reload();
  });
}
