// Board cards and "Add card" open in a dialog instead of a new page. The card page, its edit page and the new-card
// page stay the no-script fallback: the dialog fetches one, imports its `[data-card-panel]` and posts forms with fetch.
// A card opens in its reading view; Edit swaps in the edit form, and Save or Cancel return to the reading view.
// The board refreshes through live updates after a write (or a reload when those are off).
import { announceAdded, revealCard } from './board-reveal.js';

const dialog = document.querySelector('[data-card-dialog]');
const CARD_ID = /^c-[0-9a-hjkmnp-tv-z]{6}$/u;
const CARD = /^\/cards\/(c-[0-9a-hjkmnp-tv-z]{6})(\/edit)?$/u;

if (dialog) {
  const heading = dialog.querySelector('[data-card-dialog-title]');
  const body = dialog.querySelector('[data-card-dialog-body]');
  const content = dialog.querySelector('[data-card-dialog-content]');
  const status = dialog.querySelector('[data-card-dialog-status]');
  const projectLink = dialog.querySelector('[data-card-dialog-project]');
  let opener = null;
  let sequence = 0;
  let dirty = false;
  let writing = false;
  let changed = false;
  let added = null;
  let addedTitle = '';
  let current = null;
  let again = false;
  let announce = 0;

  const say = (text) => { status.textContent = text; status.hidden = !text; };
  // A card link opens the card's reading view (or its edit form for an /edit link); "Add card" the new-card form.
  const urlOf = (href) => {
    const url = new URL(href, location.href);
    if (url.origin !== location.origin) return null;
    if (CARD.test(url.pathname) || url.pathname === '/cards/new') return `${url.pathname}${url.search}`;
    return null;
  };
  const fetchPage = (url, options = {}) =>
    // no-referrer would send Origin: null on POST, which the write guard rejects.
    fetch(url, { credentials: 'same-origin', referrerPolicy: 'same-origin', ...options });
  // The short message of a refusal page (PageState or the write error page), without the page chrome.
  const messageOf = (html) => {
    const page = new DOMParser().parseFromString(html, 'text/html');
    const main = page.querySelector('main');
    const parts = [...(main?.querySelectorAll('h1, h2, p') ?? [])].map((node) => node.textContent.trim())
      .filter(Boolean).slice(0, 2);
    return parts.join(' — ');
  };
  const kind = () => content.querySelector('[data-card-panel]')?.dataset.cardPanelKind ?? '';
  // The one-line status fields wrap, so long text stays readable; Enter never adds a line break.
  const fit = (field) => {
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  };

  const load = async (url) => {
    const id = ++sequence;
    current = url;
    body.setAttribute('aria-busy', 'true');
    say(content.childElementCount ? '' : status.dataset.loading);
    try {
      const response = await fetchPage(url);
      const html = await response.text();
      if (id !== sequence || !dialog.open) return;
      const panel = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-card-panel]');
      if (!response.ok || !panel) {
        content.replaceChildren();
        say(messageOf(html) || status.dataset.error);
        return;
      }
      const imported = document.importNode(panel, true);
      heading.textContent = panel.dataset.cardPanelTitle || heading.textContent;
      // "Go to project" belongs to the reading view of a card that has a project.
      const project = panel.dataset.cardPanelKind === 'read' ? panel.dataset.cardProjectHref : '';
      projectLink.hidden = !project;
      if (project) projectLink.href = project;
      content.replaceChildren(imported);
      body.scrollTop = 0;
      say('');
      dirty = false;
      for (const field of imported.querySelectorAll('.card-status-input')) fit(field);
      // The shortcut only exists with this script, so its hint is shown here.
      for (const hint of imported.querySelectorAll('[data-card-again-hint]')) hint.hidden = false;
      const field = imported.querySelector('.card-title-input');
      if (field) {
        field.focus();
        if (imported.dataset.cardPanelKind === 'edit') field.setSelectionRange(field.value.length, field.value.length);
      } else {
        imported.querySelector('[data-card-panel-edit]')?.focus();
      }
    } catch {
      if (id === sequence && dialog.open) say(status.dataset.error);
    } finally {
      if (id === sequence) body.setAttribute('aria-busy', 'false');
    }
  };

  const discardOk = () => !dirty || window.confirm(status.dataset.discard);
  const close = () => { if (!writing && discardOk()) dialog.close(); };
  // The reading view of the card the dialog shows, for Cancel and after a save.
  const readUrl = () => {
    const match = CARD.exec(new URL(current ?? '/', location.href).pathname);
    return match ? `/cards/${match[1]}` : null;
  };

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey
      || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a.board-card, a.column-add') : null;
    if (!link || !link.closest('.board')) return;
    const url = urlOf(link.href);
    if (!url) return;
    event.preventDefault();
    if (dialog.open) return;
    opener = link;
    changed = false;
    added = null;
    content.replaceChildren();
    heading.textContent = '';
    projectLink.hidden = true;
    dialog.showModal();
    void load(url);
  });

  content.addEventListener('input', (event) => {
    dirty = true;
    if (event.target instanceof HTMLTextAreaElement && event.target.matches('.card-status-input')) {
      const field = event.target;
      if (/[\r\n]/u.test(field.value)) field.value = field.value.replace(/[\r\n]+/gu, ' ');
      fit(field);
    }
  });
  content.addEventListener('keydown', (event) => {
    // Shift+Enter in the new-card form saves the card and keeps the dialog open for the next one.
    // Safari can end an IME composition with a keydown that is no longer composing but still has keyCode 229.
    if (event.key === 'Enter' && event.shiftKey && !event.isComposing && event.keyCode !== 229 && kind() === 'new'
      && event.target instanceof Element && event.target.matches('input, select')) {
      const form = event.target.closest('form');
      if (!form) return;
      event.preventDefault();
      // A held key repeats: only the first press saves, so a refused save is not sent again and again.
      if (!writing && !event.repeat) {
        again = true;
        form.requestSubmit();
        // A refused form (empty title) never reaches the submit handler.
        again = false;
      }
      return;
    }
    if (event.key === 'Enter' && event.target instanceof Element && event.target.matches('.card-status-input')) {
      event.preventDefault();
    }
  });
  content.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || event.button !== 0 || event.metaKey || event.ctrlKey) return;
    const cancel = event.target.closest('[data-card-panel-cancel]');
    if (cancel) {
      event.preventDefault();
      // Cancel on an edit form goes back to reading the card; on the new-card form it closes the dialog.
      const back = kind() === 'edit' ? readUrl() : null;
      if (!back) close();
      else if (discardOk()) void load(back);
      return;
    }
    // Edit, and links to other cards (related cards), stay in the dialog.
    const link = event.target.closest('a[href]');
    const url = link && urlOf(link.href);
    if (url && url !== '/cards/new') {
      event.preventDefault();
      if (discardOk()) void load(url);
    }
  });
  content.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    if (writing) return;
    writing = true;
    const another = again;
    again = false;
    const panelKind = kind();
    const title = form.querySelector('input[name="title"]')?.value.trim() || '';
    // What was sent, so a field typed into while the save was on its way is not cleared afterwards.
    const fields = [...form.querySelectorAll('input[name="title"], textarea')];
    const sent = new Map(fields.map((field) => [field, field.value]));
    const buttons = [...form.querySelectorAll('button[type="submit"]')];
    for (const button of buttons) button.disabled = true;
    body.setAttribute('aria-busy', 'true');
    say('');
    let done = false;
    try {
      if (panelKind === 'new') {
        const data = new URLSearchParams(new FormData(form));
        if (another) data.set('again', '1');
        const response = await fetchPage(form.action, { method: 'POST', body: data, redirect: 'follow' });
        const target = response.url ? new URL(response.url, location.origin) : null;
        const addedId = response.redirected && target && target.origin === location.origin
          && target.pathname === (another ? '/cards/new' : '/board') ? target.searchParams.get('added') : null;
        if (addedId && CARD_ID.test(addedId)) {
          done = true;
          changed = true;
          dirty = false;
          added = addedId;
        } else {
          say(messageOf(await response.text()) || status.dataset.saveError);
        }
      } else {
        // A write answers 303; with `manual` that is an opaque redirect. Anything else is a refusal page.
        const response = await fetchPage(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)),
          redirect: 'manual' });
        if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
          done = true;
          changed = true;
          dirty = false;
        } else {
          say(messageOf(await response.text()) || status.dataset.saveError);
        }
      }
    } catch {
      say(status.dataset.saveError);
    } finally {
      writing = false;
      body.setAttribute('aria-busy', 'false');
      for (const button of buttons) button.disabled = false;
    }
    if (!done) return;
    if (another && panelKind === 'new') {
      // Column, position, project and priority stay; the title and the details start empty again.
      for (const [field, value] of sent) {
        if (field.value !== value) continue;
        field.value = '';
        if (field.matches('.card-status-input')) fit(field);
      }
      const details = form.querySelector('details.card-details');
      if (details && [...details.querySelectorAll('textarea')].every((field) => !field.value)) details.open = false;
      form.querySelector('input[name="title"]')?.focus();
      addedTitle = title;
      const text = status.dataset.addedAgain || 'Added: {title}';
      status.textContent = '';
      status.hidden = false;
      // The region is shown first and filled a moment later, so screen readers announce the change.
      clearTimeout(announce);
      announce = setTimeout(() => {
        if (dialog.open) say(text.includes('{title}') ? text.replace('{title}', () => title) : `${text} ${title}`);
      }, 50);
      return;
    }
    // A new card closes the dialog; an edit, a checked item or a comment shows the card as it is now.
    const back = panelKind === 'new' ? null : readUrl();
    if (back) { void load(back); return; }
    addedTitle = title;
    dialog.close();
  });

  dialog.querySelector('[data-card-dialog-close]').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => { if (writing || !discardOk()) event.preventDefault(); });
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
  });
  dialog.addEventListener('close', () => {
    sequence += 1;
    clearTimeout(announce);
    dirty = false;
    current = null;
    content.replaceChildren();
    say('');
    // Without live updates the board would not show what changed.
    const addedId = added;
    added = null;
    if (changed && !document.querySelector('[data-live-status]')) {
      if (addedId) {
        const next = new URL(location.href);
        next.searchParams.set('added', addedId);
        next.hash = `card-${addedId}`;
        location.assign(next.href);
      } else {
        location.reload();
      }
      return;
    }
    if (opener?.isConnected) opener.focus();
    else document.getElementById(opener?.closest('li')?.id ?? '')?.querySelector('a')?.focus();
    // The close event runs after the dialog has closed: reveal the new card only now, so its focus wins over
    // the opener's.
    if (addedId) {
      announceAdded(addedId, addedTitle);
      revealCard(addedId);
    }
  });
}
