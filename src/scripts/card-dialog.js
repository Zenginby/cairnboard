import { ANSWER_GUARD_MS } from './answer-guard.js';
// Board cards and "Add card" open in a dialog instead of a new page, and so do the floating "New card" button, the
// `C` key and a project page's "Add card" link, on every page that has the dialog. The card page, its edit page and
// the new-card page stay the no-script fallback: the dialog fetches one, imports its `[data-card-panel]` and posts
// forms with fetch. A card opens in its reading view; Edit swaps in the edit form, and Save or Cancel return to the
// reading view. The board refreshes through live updates after a write (or a reload when those are off); another page
// shows a toast for the added card, after a reload of its own when live updates are off.
import { announceAdded, revealCard } from './board-reveal.js';
import { clearTitleError, refuseEmptyTitle } from './card-title.js';
import { syncTopics } from './card-topic.js';
import { typing } from './typing.js';

const dialog = document.querySelector('[data-card-dialog]');
const CARD_ID = /^c-[0-9a-hjkmnp-tv-z]{6}$/u;
// Carries "a card was added" over the reload of a page that has no live updates.
const ADDED_KEY = 'cairn:card-added';
const ANSWER_FOCUS_KEY = 'cairn:answer-focus';
// Wide view of the dialog (#157), remembered in this browser.
const WIDE_KEY = 'cairn:card-dialog-wide';
const CARD = /^\/cards\/(c-[0-9a-hjkmnp-tv-z]{6})(\/edit)?$/u;

if (dialog) {
  const heading = dialog.querySelector('[data-card-dialog-title]');
  const body = dialog.querySelector('[data-card-dialog-body]');
  const content = dialog.querySelector('[data-card-dialog-content]');
  const status = dialog.querySelector('[data-card-dialog-status]');
  const projectLink = dialog.querySelector('[data-card-dialog-project]');
  const wide = dialog.querySelector('[data-card-dialog-wide]');
  const setWide = (on) => {
    dialog.toggleAttribute('data-wide', on);
    wide?.setAttribute('aria-pressed', String(on));
  };
  try { setWide(localStorage.getItem(WIDE_KEY) === 'on'); } catch { /* Storage may be unavailable. */ }
  wide?.addEventListener('click', () => {
    const on = !dialog.hasAttribute('data-wide');
    setWide(on);
    try {
      if (on) localStorage.setItem(WIDE_KEY, 'on');
      else localStorage.removeItem(WIDE_KEY);
    } catch { /* The choice then lasts for this page only. */ }
  });
  let opener = null;
  let returnTo = null;
  let sequence = 0;
  let dirty = false;
  let writing = false;
  let changed = false;
  let added = null;
  let addedTitle = '';
  let current = null;
  let again = false;
  let announce = 0;
  let answerGuardUntil = 0;
  // Set from the moment the dialog is told to close until its close cleanup has run; a request to open waits.
  let closing = false;
  // Set while the dialog has been shown and its close cleanup has not run yet. Escape can close a modal dialog
  // without a cancel event, and the close event comes a task later: an open in between waits for it too (#187).
  let shown = false;
  let pendingOpen = null;
  // The heading a card link shows until the card has loaded.
  const fallbackHeading = heading.textContent;
  // The board reveals the added card itself; any other page only says so.
  const onBoard = dialog.hasAttribute('data-card-board');

  // The live board (or a reload with live updates off) may replace the answer link while the dialog is open.
  const answerOpener = (href) => {
    const id = CARD.exec(new URL(href, location.href).pathname)?.[1];
    const card = id && document.getElementById(`card-${id}`);
    return card && ([...card.querySelectorAll('a.card-answer-link')].find((link) => link.href === href)
      ?? card.querySelector('a.board-card'));
  };
  const restoreFocus = (target) => {
    if (target?.checkVisibility?.({ visibilityProperty: true }) === false) {
      document.querySelector('main')?.focus({ preventScroll: true });
    } else target?.focus();
  };
  if (onBoard) {
    try {
      const href = sessionStorage.getItem(ANSWER_FOCUS_KEY);
      if (href) {
        sessionStorage.removeItem(ANSWER_FOCUS_KEY);
        restoreFocus(answerOpener(href));
      }
    } catch { /* Storage may be unavailable. */ }
  }

  try {
    const raw = sessionStorage.getItem(ADDED_KEY);
    if (raw) {
      sessionStorage.removeItem(ADDED_KEY);
      const remembered = JSON.parse(raw);
      if (!onBoard && CARD_ID.test(remembered?.id)) announceAdded(remembered.id, String(remembered.title ?? ''));
    }
  } catch { /* storage is off: the card is added all the same */ }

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
    const alert = page.querySelector('[data-form-error]') ?? page.querySelector('.waiting-error[role="alert"]');
    if (alert) return alert.textContent.trim();
    const main = page.querySelector('main');
    const parts = [...(main?.querySelectorAll('h1, h2, p') ?? [])].map((node) => node.textContent.trim())
      .filter(Boolean).slice(0, 2);
    return parts.join(' — ');
  };
  // The imported panel carries the page's own ids (`card-title`, ...). A page can have the same form (a card's edit
  // page), so every id in the dialog gets a prefix, and the attributes that point at one follow it.
  const ID_LISTS = ['for', 'aria-describedby', 'aria-labelledby', 'aria-controls', 'aria-owns', 'aria-details',
    'aria-activedescendant', 'list', 'form', 'headers'];
  const namespaceIds = (root) => {
    const ids = new Set([...root.querySelectorAll('[id]'), ...(root.id ? [root] : [])].map((node) => node.id));
    if (!ids.size) return;
    const rename = (value) => value.split(/\s+/u).filter(Boolean)
      .map((token) => (ids.has(token) ? `dialog-${token}` : token)).join(' ');
    for (const node of [root, ...root.querySelectorAll('*')]) {
      if (node.id && ids.has(node.id)) node.id = `dialog-${node.id}`;
      for (const name of ID_LISTS) {
        if (node.hasAttribute(name)) node.setAttribute(name, rename(node.getAttribute(name)));
      }
      const href = node.getAttribute('href');
      if (href?.startsWith('#') && ids.has(href.slice(1))) node.setAttribute('href', `#dialog-${href.slice(1)}`);
    }
  };
  const kind = () => content.querySelector('[data-card-panel]')?.dataset.cardPanelKind ?? '';
  // The one-line status fields wrap, so long text stays readable; Enter never adds a line break.
  const fit = (field) => {
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  };

  // The reading view's filled fields, by form. A suggested default is separate from what the owner typed.
  const drafts = (except) => [...content.querySelectorAll('[data-card-panel-kind="read"] textarea[name="text"]')]
    .filter((field) => field.form !== except && field.value)
    .map((field) => ({ action: field.form.getAttribute('action'), text: field.value,
      suggested: field.value === field.defaultValue }));
  const draftField = (panel, { action }) =>
    [...panel.querySelectorAll('textarea[name="text"]')].find((field) => field.form?.getAttribute('action') === action);

  // `keep` restores the fields after the panel is drawn again. With `refused` (the message of a write that was not
  // saved) the panel is only replaced when all of that text has a place in the new one.
  const load = async (url, { keep = [], refused = '' } = {}) => {
    const id = ++sequence;
    current = url;
    body.setAttribute('aria-busy', 'true');
    say(refused || (content.childElementCount ? '' : status.dataset.loading));
    try {
      const response = await fetchPage(url);
      const html = await response.text();
      if (id !== sequence || !dialog.open) return;
      const panel = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-card-panel]');
      if (refused && (!response.ok || !panel || !keep.every((draft) => draft.suggested || draftField(panel, draft)))) {
        return;
      }
      if (!response.ok || !panel) {
        content.replaceChildren();
        say(messageOf(html) || status.dataset.error);
        return;
      }
      const imported = document.importNode(panel, true);
      namespaceIds(imported);
      const fromAnswer = answerGuardUntil === Infinity;
      if (fromAnswer) {
        // The number may now belong to a different suggestion than the one on the board.
        const field = imported.querySelector('[data-answer-form] textarea');
        if (field?.value && field.value !== opener.title) {
          field.value = field.defaultValue = '';
          for (const choice of field.form.querySelectorAll('[data-choice][aria-pressed="true"]')) {
            choice.setAttribute('aria-pressed', 'false');
          }
        }
      }
      heading.textContent = panel.dataset.cardPanelTitle || heading.textContent;
      // "Go to project" belongs to the reading view of a card that has a project.
      const project = panel.dataset.cardPanelKind === 'read' ? panel.dataset.cardProjectHref : '';
      projectLink.hidden = !project;
      if (project) projectLink.href = project;
      content.replaceChildren(imported);
      if (fromAnswer) answerGuardUntil = performance.now() + ANSWER_GUARD_MS;
      body.scrollTop = 0;
      say(refused);
      dirty = false;
      for (const draft of keep) {
        // If the answer box is gone, only text the owner typed can move to the comment box.
        const field = draftField(imported, draft)
          ?? (!draft.suggested && imported.querySelector('#dialog-comments textarea'));
        if (!field || field.value) continue;
        if (draft.suggested) {
          field.value = field.defaultValue = draft.text;
          for (const choice of field.form.querySelectorAll('[data-choice]')) {
            choice.setAttribute('aria-pressed', String(choice.dataset.choice === draft.text));
          }
          continue;
        }
        field.value = draft.text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      for (const field of imported.querySelectorAll('.card-status-input')) fit(field);
      // The shortcut only exists with this script, so its hint is shown here.
      for (const hint of imported.querySelectorAll('[data-card-again-hint]')) hint.hidden = false;
      if (imported.dataset.cardPanelKind === 'new') {
        // The dialog's header closes it: the form's own Cancel link is only for the page. Our empty-title message
        // replaces the browser's bubble, so the native check is off here.
        imported.querySelector('[data-card-panel-cancel]')?.remove();
        for (const form of imported.querySelectorAll('form')) form.noValidate = true;
      }
      const field = imported.querySelector('.card-title-input');
      if (field) {
        syncTopics(field.form);
        field.focus();
        if (imported.dataset.cardPanelKind === 'edit') field.setSelectionRange(field.value.length, field.value.length);
      } else {
        const send = new URL(url, location.href).searchParams.has('answer')
          && imported.querySelector('[data-answer-form] textarea')?.value
          && imported.querySelector('[data-answer-form] button[type="submit"]');
        (send || imported.querySelector('[data-card-panel-edit]'))?.focus();
      }
    } catch {
      if (id === sequence && dialog.open) say(status.dataset.error);
    } finally {
      if (id === sequence) {
        if (answerGuardUntil === Infinity) answerGuardUntil = 0;
        body.setAttribute('aria-busy', 'false');
      }
    }
  };

  const discardOk = () => !dirty || window.confirm(status.dataset.discard);
  const shut = () => {
    // A dialog that is already closed sends no close event, so `closing` would never be cleared again.
    if (!dialog.open) return;
    closing = true;
    dialog.close();
  };
  const close = () => { if (!writing && discardOk()) shut(); };
  // The reading view of the card the dialog shows, for Cancel and after a save.
  const readUrl = () => {
    const match = CARD.exec(new URL(current ?? '/', location.href).pathname);
    return match ? `/cards/${match[1]}` : null;
  };

  // Shows the dialog on `url` (a card, or the new-card form), for the control that was used. `options.focus` is
  // where focus goes back to when the dialog closes (the control by default), `options.instant` skips the entrance
  // animation, as for anything opened with a key.
  const show = (control, url, options = {}) => {
    if (closing || (shown && !dialog.open)) { pendingOpen = [control, url, options]; return; }
    opener = control;
    // While the answer panel loads, protect the backdrop too. Start the timed guard when it is drawn.
    answerGuardUntil = control.matches('a.card-answer-link') ? Infinity : 0;
    returnTo = options.focus ?? null;
    changed = false;
    added = null;
    content.replaceChildren();
    // Named from the start, also while the page is loading or fails: the form by its own title, a card as "Card".
    heading.textContent = url.startsWith('/cards/new') ? dialog.dataset.newTitle || fallbackHeading : fallbackHeading;
    projectLink.hidden = true;
    if (options.instant) {
      dialog.dataset.instant = '';
      // Only the entrance skips its animation: the flag goes once the first frame is drawn.
      requestAnimationFrame(() => requestAnimationFrame(() => { delete dialog.dataset.instant; }));
    }
    dialog.showModal();
    shown = true;
    void load(url);
  };

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey
      || event.altKey) return;
    const link = event.target instanceof Element
      ? event.target.closest('a.board-card, a.card-answer-link, a.column-add, a[data-new-card-fab], a[data-card-new]')
      : null;
    if (!link) return;
    // Card links and a column's "Add card" belong to the board; the other openers work on any page.
    if (link.matches('a.board-card, a.card-answer-link, a.column-add') && !link.closest('.board')) return;
    const url = urlOf(link.href);
    if (!url) return;
    event.preventDefault();
    if (dialog.open) return;
    show(link, url);
  });

  // `C` opens the new-card form (the floating button's link, so a project page keeps its project).
  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key.toLowerCase() !== 'c') return;
    if (typing(event.target) || document.querySelector('dialog[open]')) return;
    const fab = document.querySelector('a[data-new-card-fab]');
    const url = fab && urlOf(fab.href);
    if (!url) return;
    event.preventDefault();
    // Focus goes back to what had it, not to the button the key never touched.
    const active = document.activeElement;
    const focus = active instanceof HTMLElement && active !== document.body && active !== document.documentElement
      ? active : null;
    show(fab, url, { focus, instant: true });
  });

  content.addEventListener('input', (event) => {
    dirty = true;
    if (event.target instanceof HTMLInputElement && event.target.name === 'title' && event.target.form) {
      clearTitleError(event.target.form);
    }
    if (event.target instanceof HTMLTextAreaElement && event.target.matches('.card-status-input')) {
      const field = event.target;
      if (/[\r\n]/u.test(field.value)) field.value = field.value.replace(/[\r\n]+/gu, ' ');
      fit(field);
    }
  });
  content.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.repeat && event.target instanceof Element
      && event.target.matches('[data-answer-form] button[type="submit"]')) event.preventDefault();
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
        // The submit handler runs inside requestSubmit and reads `again` first. An empty title is refused there too:
        // the native check is off in this form, so the flag is only cleared after the handler has seen it.
        form.requestSubmit();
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
      // Cancel on an edit form goes back to reading the card (the dialog's new-card form has no Cancel link).
      const back = kind() === 'edit' ? readUrl() : null;
      if (!back) close();
      else if (discardOk()) void load(back);
      return;
    }
    // Edit, and links to other cards (related cards), stay in the dialog.
    const link = event.target.closest('a[href]');
    if (link?.matches('.card-open-page')) return;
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
    if (form.hasAttribute('data-answer-form') && (performance.now() < answerGuardUntil || !form.reportValidity())) {
      return;
    }
    const another = again;
    again = false;
    const panelKind = kind();
    if (panelKind === 'new' && refuseEmptyTitle(form)) return;
    writing = true;
    const title = form.querySelector('input[name="title"]')?.value.trim() || '';
    // What was sent, so a field typed into while the save was on its way is not cleared afterwards.
    const fields = [...form.querySelectorAll('input[name="title"], textarea')];
    const sent = new Map(fields.map((field) => [field, field.value]));
    const buttons = [...form.querySelectorAll('button[type="submit"]')];
    for (const button of buttons) button.disabled = true;
    body.setAttribute('aria-busy', 'true');
    say('');
    let done = false;
    let refused = '';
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
          const message = messageOf(await response.text()) || status.dataset.saveError;
          say(message);
          if (response.status === 409 && form.hasAttribute('data-answer-form')) refused = message;
        }
      }
    } catch {
      say(status.dataset.saveError);
    } finally {
      writing = false;
      body.setAttribute('aria-busy', 'false');
      for (const button of buttons) button.disabled = false;
    }
    // The question changed meanwhile: show it as it is now, with the unsent answer still in its box.
    if (refused) { void load(readUrl(), { keep: drafts(), refused }); return; }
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
    if (back) { void load(back, { keep: drafts(form) }); return; }
    addedTitle = title;
    shut();
  });

  dialog.querySelector('[data-card-dialog-close]').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    if (writing || !discardOk()) event.preventDefault();
    else closing = true;
  });
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog || performance.now() < answerGuardUntil) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
  });
  dialog.addEventListener('close', () => {
    closing = false;
    shown = false;
    sequence += 1;
    clearTimeout(announce);
    dirty = false;
    current = null;
    content.replaceChildren();
    say('');
    const addedId = added;
    added = null;
    // Without live updates the page would not show what changed.
    if (changed && !document.querySelector('[data-live-status]')) {
      if (onBoard) {
        if (addedId) {
          const next = new URL(location.href);
          next.searchParams.set('added', addedId);
          next.hash = `card-${addedId}`;
          location.assign(next.href);
        } else {
          if (opener?.matches('a.card-answer-link')) {
            try { sessionStorage.setItem(ANSWER_FOCUS_KEY, opener.href); } catch { /* Storage may be unavailable. */ }
          }
          location.reload();
        }
        return;
      }
      // Another page that lists cards (a project's open cards, Home) reloads, and says so once it is back.
      if (addedId && dialog.hasAttribute('data-card-live')) {
        try { sessionStorage.setItem(ADDED_KEY, JSON.stringify({ id: addedId, title: addedTitle })); } catch { /* */ }
        location.reload();
        return;
      }
    }
    // The page may have been redrawn by live updates: its "Add card" link is then a new element.
    const back = returnTo?.isConnected ? returnTo : opener?.isConnected ? opener
      : opener?.matches('a.card-answer-link') ? answerOpener(opener.href)
      : opener?.matches('a[data-card-new]') ? document.querySelector('a[data-card-new]') : null;
    restoreFocus(back ?? document.getElementById(opener?.closest('li')?.id ?? '')?.querySelector('a'));
    // The close event runs after the dialog has closed: reveal the new card only now, so its focus wins over
    // the opener's.
    if (addedId) {
      announceAdded(addedId, addedTitle);
      if (onBoard) revealCard(addedId);
    }
    // A request that came in while the dialog was closing opens now, on a clean dialog.
    const next = pendingOpen;
    pendingOpen = null;
    if (next) show(...next);
  });
}
