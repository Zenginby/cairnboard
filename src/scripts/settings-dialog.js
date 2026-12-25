// The page remains the no-script fallback; its shared panel and section list are imported into this native dialog.
import { disableWorkspace } from './focus-sync.js';
import { settingsTabList } from './settings-tab-list.js';
import './settings-save.js';

const SKILL_FORMS = ['/settings/updates/skill', '/settings/updates/skills'];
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
  let returnFocus = opener;
  // The section the reader last picked stays open across saves and reopening.
  let current = null;
  // Appearance needs no data from the server: the window shows it in a stand-in for General until the sections load,
  // then the same rows move into that section, so a choice or focus made meanwhile stays.
  const standIn = body.querySelector('[data-settings-stand-in]');
  const glassBox = standIn.querySelector('[data-glass-choice]');
  const moveGlass = (move) => {
    const focused = glassBox.contains(document.activeElement) ? document.activeElement : null;
    move();
    focused?.focus({ preventScroll: true });
  };

  // After a language change the kept rows take their words from the page's copy, which has the same markup.
  const words = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), found = [];
    while (walker.nextNode()) if (walker.currentNode.data.trim()) found.push(walker.currentNode);
    return found;
  };
  const translate = (copy) => {
    const next = words(copy), own = words(glassBox);
    if (next.length === own.length) own.forEach((node, index) => { node.data = next[index].data; });
  };

  // Back to the stacked layout: no section list (loading, errors, no list from the server).
  const untab = () => {
    body.querySelector(':scope > .settings-nav')?.remove();
    delete body.dataset.settingsTabs;
    standIn.hidden = false;
    if (!standIn.contains(glassBox)) moveGlass(() => standIn.append(glassBox));
  };
  const place = (nav) => {
    // A new-tab or middle click opens the section on the Settings page, not the page under the window.
    for (const link of nav.querySelectorAll('ol a')) link.setAttribute('href', `/settings${link.hash}`);
    nav.querySelector('select').id = 'settings-dialog-section';
    nav.querySelector('label[for]')?.setAttribute('for', 'settings-dialog-section');
    body.prepend(nav);
  };
  // While the sections load, the window already has its final layout: the section list (named by the shell) with
  // the open section marked, and that section's place held by the Appearance rows or the loading rows.
  const listed = (() => {
    try { return JSON.parse(dialog.dataset.settingsSections ?? ''); } catch { return null; }
  })();
  const placeholder = () => {
    if (!listed) return;
    const nav = document.createElement('nav');
    nav.className = 'settings-nav';
    nav.setAttribute('aria-label', listed.nav);
    const ol = nav.appendChild(document.createElement('ol'));
    for (const { name, label } of listed.items) {
      const link = ol.appendChild(document.createElement('li')).appendChild(document.createElement('a'));
      link.className = 'action-link';
      link.href = `#settings-${name}`;
      link.textContent = label;
    }
    const picker = nav.appendChild(document.createElement('div'));
    picker.className = 'panel card-field settings-section-picker';
    picker.hidden = true;
    picker.append(Object.assign(document.createElement('label'), { htmlFor: 'settings-section',
      textContent: listed.picker }), Object.assign(document.createElement('select'), { id: 'settings-section' }));
    place(nav);
    // A stand-in for the eye and the mouse only: keyboard and screen reader users meet the real list once it loads,
    // so focus never sits on something about to be replaced.
    nav.setAttribute('aria-hidden', 'true');
    const list = nav.querySelector('ol');
    const select = nav.querySelector('select');
    const links = [...list.querySelectorAll('a')];
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', nav.getAttribute('aria-label'));
    list.setAttribute('aria-orientation', 'vertical');
    for (const link of links) {
      link.parentElement.setAttribute('role', 'presentation');
      link.setAttribute('role', 'tab');
      select.add(new Option(link.textContent.trim(), link.hash.slice(1)));
    }
    select.disabled = true;
    select.tabIndex = -1;
    select.parentElement.hidden = false;
    const mark = () => {
      const id = links.some((link) => link.hash.slice(1) === current) ? current : links[0]?.hash.slice(1);
      for (const link of links) {
        const selected = link.hash.slice(1) === id;
        link.setAttribute('aria-selected', String(selected));
        link.tabIndex = -1;
      }
      select.value = id;
      const first = id === links[0]?.hash.slice(1);
      standIn.hidden = !first;
      skeleton.hidden = first;
    };
    // A tab picked before the sections arrive opens once they do.
    list.addEventListener('click', (event) => {
      const link = event.target.closest('a');
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      current = link.hash.slice(1);
      mark();
    });
    mark();
    body.dataset.settingsTabs = '';
  };
  const tab = (nav, imported, focusName) => {
    place(nav);
    const tabs = settingsTabList({
      nav,
      panelFor: (id) => imported.querySelector(`#${CSS.escape(id)}`),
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
  const loadError = error.firstChild.textContent;
  const failed = (message = loadError) => {
    error.firstChild.textContent = message;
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
      const response = await fetch(url, { credentials: 'same-origin', referrerPolicy: 'same-origin',
        headers: { Accept: 'text/html' }, ...options });
      const returned = new URL(response.url);
      if (options.method === 'POST' && response.redirected && returned.pathname === '/settings'
        && returned.searchParams.has('saved')) {
        changed = true;
        if (!dialog.open && focusName !== 'focusWorkspace') return;
      }
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      if (!response.ok) {
        if (id !== sequence || !dialog.open) return;
        const message = SKILL_FORMS.includes(focusName) && page.querySelector('main p')?.textContent;
        return failed(message ? `${message} ` : undefined);
      }
      const off = page.querySelector('[data-focus-off]');
      if (off && options.method === 'POST' && response.redirected
        && returned.searchParams.get('saved') === 'extension-focusWorkspace') {
        await disableWorkspace(off.dataset.scope);
      }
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
      // The page's own copy of the Appearance rows makes way for the window's, whose controls already work.
      const slot = imported.querySelector('[data-glass-choice]');
      if (slot) {
        translate(slot);
        moveGlass(() => slot.replaceWith(glassBox));
        standIn.hidden = true;
      }
      const nav = page.querySelector('.settings-nav');
      if (nav) tab(document.importNode(nav, true), imported, focusName);
      loading(false);
      // Focus the owner moved elsewhere while the save ran stays there.
      const idle = !dialog.contains(document.activeElement) || document.activeElement === dialog;
      if (focusName && idle) {
        const form = [...content.querySelectorAll('form')].find((item) =>
          (item.querySelector('[name="name"]')?.value ?? item.getAttribute('action')) === focusName);
        if (SKILL_FORMS.includes(focusName)) {
          const confirm = content.querySelector(
            ':is([aria-describedby="skill-warning"], [aria-describedby="skills-warning"])');
          (confirm ?? content.querySelector('#settings-updates-panel'))?.focus();
        } else {
          // A saved field has no Save button left, and a column at the edge loses its arrow.
          const targets = [form?.querySelector('button[type="submit"]'),
            form?.querySelector('select, input:not([type="hidden"], [type="radio"]), input[type="radio"]:checked'),
            content.querySelector('[role="tabpanel"]:not([hidden])')];
          targets.find((target) => target?.checkVisibility())?.focus();
        }
      }
    } catch {
      if (id === sequence && dialog.open) failed();
    }
  };

  const open = (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (dialog.open) return;
    returnFocus = event.currentTarget;
    error.hidden = true;
    // A POST already in flight keeps its content and lock if the window is reopened.
    if (!writing) {
      if (event.currentTarget.hash) current = event.currentTarget.hash.slice(1);
      untab();
      content.replaceChildren();
      loading(true);
      placeholder();
    }
    dialog.showModal();
    if (!writing) load('/settings');
  };
  opener.addEventListener('click', open);
  document.querySelector('[data-update-open]')?.addEventListener('click', open);
  const refreshNotifications = () => {
    if (!document.querySelector('[data-live]')) {
      document.dispatchEvent(new CustomEvent('live:change', { detail: { kinds: ['update'] } }));
    }
  };
  dialog.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !content.contains(form) || form.hasAttribute('data-install')) return;
    event.preventDefault();
    if (writing) return;
    const data = new URLSearchParams(new FormData(form));
    const focusName = form.querySelector('[name="name"]')?.value ?? form.getAttribute('action');
    writing = true;
    error.hidden = true;
    body.setAttribute('aria-busy', 'true');
    for (const field of content.querySelectorAll('form :is(button, select, input)')) field.disabled = true;
    try {
      // Send once: on any failure the owner gets the page link, never a second native form submission.
      await load(form.action, { method: 'POST', body: data }, focusName);
    } finally {
      writing = false;
      body.setAttribute('aria-busy', 'false');
      // A close during any write waits for its result before refreshing the shell.
      if (!dialog.open) {
        if (changed) location.reload();
        else refreshNotifications();
      }
    }
  });
  dialog.querySelector('[data-settings-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    // The event comes a moment after closing; a window already open again keeps its new load and its focus.
    if (dialog.open) return;
    if (!writing) sequence++;
    const target = returnFocus.checkVisibility({ visibilityProperty: true }) ? returnFocus : opener;
    target.focus({ preventScroll: true });
    if (!writing) {
      if (changed) location.reload();
      else refreshNotifications();
    }
  });
}

// The page and the dialog both stay open through a restart. Never retry the POST.
document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!form.matches('form[data-install]')) return;
  event.preventDefault();
  const button = form.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  const status = form.querySelector('[role="status"]');
  status.textContent = form.dataset.updating;
  const reopen = () => {
    history.replaceState(null, '', '/settings#settings-updates');
    location.reload();
  };
  const refused = (header) => {
    const reason = ['busy', 'space', 'permission', 'failed'].find((reason) => header === `backup-${reason}`);
    status.textContent = (reason && form.getAttribute(`data-backup-${reason}`)) || form.dataset.refused;
    if (reason) form.parentElement.querySelector('[data-backup-manual]').hidden = false;
    button.disabled = false;
  };
  try {
    const response = await fetch(form.action, { method: 'POST', referrerPolicy: 'same-origin',
      body: new URLSearchParams(new FormData(form)) });
    if (response.status === 401) return reopen();
    if (response.status !== 202) return refused(response.headers.get('X-Cairn-Refused'));
  } catch {
    return refused();
  }
  // This small, session-protected static response needs no data folder or page render.
  const poll = async () => {
    try {
      const response = await fetch('/speculation-rules.json', { method: 'HEAD', cache: 'no-store' });
      if (response.ok || response.status === 401) return reopen();
    } catch { /* The launcher has not brought the server back yet. */ }
    setTimeout(poll, 1000);
  };
  setTimeout(poll, 1000);
});
