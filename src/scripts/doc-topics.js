import { bindDisclosure } from './doc-toc.js';
import { normalizeSearch } from './search-text.js';
import { typing } from './typing.js';

export function matchTopics(items, query, locale) {
  const fold = (value) => normalizeSearch(value, locale).normalize('NFD')
    .replace(/\u0302/gu, '').replace(/ı/gu, 'i').normalize('NFC').replace(/\s+/gu, ' ');
  const term = fold(query);
  const keys = new Set();
  const jobs = [];
  let exact = null;
  if (term) {
    for (const item of items) {
      const code = fold(item.code);
      if (!code.includes(term) && !fold(item.text).includes(term)) continue;
      keys.add(item.key);
      if (item.job) {
        jobs.push(item.key);
        if (code === term) exact ??= item.key;
      }
    }
  }
  return { keys, target: exact ?? (jobs.length === 1 ? jobs[0] : null) };
}

function hashId(hash) {
  try { return decodeURIComponent(hash.slice(1)); } catch { return ''; }
}

export function viewForHash(hash, index) {
  const id = hashId(hash);
  const job = index.jobs.get(id);
  if (job) return { topic: job.topic, job: id, showClosed: job.closed };
  const topic = id === 'all' ? id : index.anchors.get(id) ?? index.initial;
  return { topic, job: null, showClosed: false };
}

function isClosed(job) {
  return ['closed', 'cancelled'].includes(job.dataset.state);
}

function searchText(block) {
  if (!block.hasAttribute('data-job')) return block.textContent;
  // The first span holds the title. Its siblings are translated state and step labels.
  const parts = [...block.querySelectorAll(':scope > :is(a, span):not(.job-line), .job-line > span:first-child')];
  for (const node of block.querySelector(':scope > details')?.childNodes ?? []) {
    if (node.nodeName !== 'SUMMARY') parts.push(node);
  }
  return parts.map((part) => part.textContent).join(' ');
}

function buildIndex(view, sections, links) {
  const anchors = new Map([...links].map((link) => [link.dataset.topicLink, link.dataset.topicLink]));
  const jobs = new Map();
  for (const section of sections) {
    const topic = anchors.get(section.dataset.topic) ?? 'all';
    for (const heading of section.querySelectorAll('[id^="sec-"]')) anchors.set(heading.id, topic);
    for (const job of section.querySelectorAll('[data-job][id]')) {
      jobs.set(job.id, { topic, closed: isClosed(job) });
    }
  }
  return { initial: view.dataset.initial, anchors, jobs };
}

function hide(element, hidden) {
  if (hidden) element.setAttribute('hidden', 'until-found');
  else element.removeAttribute('hidden');
}

function replaceHash(id) {
  history.replaceState(history.state, '', '#' + encodeURIComponent(id));
}

let currentTopic;
let showClosed = false;
let cleanup;

function bind(view) {
  const panel = document.querySelector('[data-doc-topics]');
  if (!panel) return;
  const details = panel.querySelector('[data-doc-topics-details]');
  const summary = panel.querySelector('[data-topic-current]');
  const links = panel.querySelectorAll('[data-topic-link]');
  const find = panel.querySelector('[data-topic-find]');
  const status = panel.querySelector('[role="status"]');
  const checkbox = view.querySelector('[data-topic-closed]');
  const sections = view.querySelectorAll('[data-topic-section]');
  if (!details || !summary || !links.length || !checkbox || !find || !status || !sections.length) return;

  const templates = panel.parentElement.dataset;
  const index = buildIndex(view, sections, links);
  const blocks = [...view.querySelectorAll('[data-topic-text], .topic-jobs > li')];
  const items = blocks.map((block, i) => ({
    key: String(i), job: block.hasAttribute('data-job'), code: block.dataset.code ?? null, text: searchText(block),
  }));
  const lists = view.querySelectorAll('.topic-jobs');
  let targetKey = null;
  const closedJobs = [...view.querySelectorAll('[data-job]')].filter(isClosed);
  const notes = view.querySelectorAll('[data-topic-closed-note]');
  const disclosure = bindDisclosure(panel, details);
  const controller = new AbortController();
  const { signal } = controller;
  cleanup = () => {
    controller.abort();
    disclosure.cleanup();
  };

  function known(id) {
    return index.anchors.has(id) || index.jobs.has(id);
  }

  function render(topic) {
    currentTopic = topic;
    if (status.textContent) {
      status.textContent = '';
      targetKey = null;
      for (const block of blocks) block.hidden = false;
      for (const list of lists) list.hidden = false;
    }
    for (const section of sections) hide(section, topic !== 'all' && section.dataset.topic !== topic);
    for (const job of closedJobs) hide(job, !showClosed);
    for (const note of notes) note.hidden = showClosed || (topic === 'all' && note.parentElement.id === 'intro');
    checkbox.checked = showClosed;
    for (const link of links) {
      if (link.dataset.topicLink !== topic) {
        link.removeAttribute('aria-current');
        continue;
      }
      link.setAttribute('aria-current', 'true');
      const finished = link.closest('#topic-finished');
      if (finished) finished.open = true;
      summary.textContent = templates.current.replace('{topic}', () => link.dataset.label);
      checkbox.parentElement.hidden = !Number(link.dataset.closed);
      checkbox.nextElementSibling.textContent = templates.showClosed.replace('{n}', link.dataset.closed);
    }
  }

  function apply() {
    const id = hashId(location.hash);
    if (location.hash && !known(id)) {
      render(index.anchors.get(currentTopic) ?? index.initial);
      return null;
    }
    const { topic, job, showClosed: reveal } = viewForHash(location.hash, index);
    if (reveal) showClosed = true;
    render(topic);
    const target = document.getElementById(id);
    const row = job && target?.querySelector('details');
    if (row) row.open = true;
    return target && view.contains(target) && !target.hidden ? target : null;
  }

  function search() {
    if (!find.value.trim()) {
      render(currentTopic);
      return;
    }
    const { keys, target } = matchTopics(items, find.value, document.documentElement.lang);
    targetKey = target;
    const matches = new Set();
    for (const { key } of items) {
      const block = blocks[key];
      block.hidden = !keys.has(key);
      if (!block.hidden) matches.add(block.closest('[data-topic-section]'));
    }
    for (const list of lists) list.hidden = !list.querySelector(':scope > li:not([hidden])');
    let parent = null;
    for (const section of sections) {
      section.hidden = !matches.has(section);
      if (section.querySelector('.topic-heading > h2')) parent = section;
      else if (parent && !section.hidden && section.querySelector('.topic-heading > h3')) parent.hidden = false;
    }
    for (const note of notes) note.hidden = true;
    checkbox.parentElement.hidden = true;
    for (const link of links) link.removeAttribute('aria-current');
    status.textContent = keys.size ? status.dataset.matches.replace('{n}', keys.size) : status.dataset.noMatch;
  }

  find.parentElement.hidden = false;
  find.addEventListener('input', search, { signal });
  find.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      find.value = '';
      search();
    } else if (event.key === 'Enter' && targetKey !== null) {
      event.preventDefault();
      const job = blocks[targetKey];
      const topic = job.closest('[data-topic-section]').dataset.topic;
      find.value = '';
      if (!disclosure.isWide()) details.open = false;
      if (isClosed(job)) showClosed = true;
      const hash = job.id || topic;
      if (hashId(location.hash) !== hash) history.pushState(history.state, '', '#' + encodeURIComponent(hash));
      render(topic);
      const row = job.querySelector('details');
      if (row) row.open = true;
      const focus = row?.querySelector('summary') ?? job;
      if (focus === job) job.tabIndex = -1;
      job.scrollIntoView();
      focus.focus({ preventScroll: true });
    }
  }, { signal });
  // Expose the field before the shared slash shortcut checks its visibility.
  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !typing(event.target)
      && !document.querySelector('dialog[open]')) details.open = true;
  }, { capture: true, signal });
  view.addEventListener('click', (event) => {
    if (!find.value || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (link?.href !== location.href || !known(hashId(location.hash))) return;
    find.value = '';
    apply()?.scrollIntoView();
  }, { signal });
  window.addEventListener('hashchange', () => {
    if (location.hash && !known(hashId(location.hash))) return;
    find.value = '';
    apply()?.scrollIntoView();
  }, { signal });
  panel.addEventListener('click', (event) => {
    if (!event.target.closest('[data-topic-link]')) return;
    if (find.value) {
      find.value = '';
      search();
    }
    if (!disclosure.isWide()) details.open = false;
  }, { signal });
  checkbox.addEventListener('change', () => {
    showClosed = checkbox.checked;
    const selected = viewForHash(location.hash, index);
    if (!showClosed && selected.showClosed) replaceHash(currentTopic);
    render(currentTopic);
  }, { signal });

  // Restoring open details during a live swap also queues toggle events.
  const open = new Set(view.querySelectorAll('details[open]'));
  view.addEventListener('toggle', ({ target }) => {
    const job = target.closest('[data-job][data-code]');
    if (!job || open.has(target) === target.open) return;
    if (target.open) open.add(target);
    else open.delete(target);
    if (find.value.trim()) return;
    if (currentTopic !== job.closest('[data-topic-section]').dataset.topic) return;
    if (target.open) replaceHash(job.id);
    else if (hashId(location.hash) === job.id) replaceHash(currentTopic);
  }, { capture: true, signal });

  view.addEventListener('beforematch', ({ target }) => {
    const section = target.closest('[data-topic-section]');
    if (!section || (target.id === 'intro' && !known('intro'))) return;
    const job = target.closest('[data-job]');
    if (job && isClosed(job)) showClosed = true;
    const next = currentTopic === 'all' ? 'all' : index.anchors.get(section.dataset.topic) ?? 'all';
    if (currentTopic !== next) replaceHash(next);
    render(next);
  }, { capture: true, signal });
  const target = apply();
  if (find.value.trim()) {
    details.open = true;
    search();
    return null;
  }
  return target;
}

function init(scroll) {
  const view = document.querySelector('[data-topic-view]');
  let target;
  try {
    cleanup?.();
    cleanup = undefined;
    if (view) target = bind(view);
  } catch (error) {
    for (const element of view?.querySelectorAll('[hidden="until-found"]') ?? []) element.removeAttribute('hidden');
    throw error;
  } finally {
    view?.setAttribute('data-ready', '');
  }
  if (scroll) target?.scrollIntoView();
}

if (typeof document !== 'undefined') {
  document.addEventListener('live:updated', () => init(false));
  const navigation = performance.getEntriesByType('navigation')[0];
  init(navigation?.type === 'navigate');
}
