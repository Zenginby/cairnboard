import { bindDisclosure } from './doc-toc.js';

function hashId(hash) {
  try { return decodeURIComponent(hash.slice(1)); } catch { return ''; }
}

export function viewForHash(hash, index) {
  const id = hashId(hash);
  const job = index.jobs.get(id);
  if (job) return { topic: job.topic, job: id, showClosed: job.closed };
  // The page always has an intro anchor, but General is a link only when it is the initial view.
  const topic = id === 'all' ? id : index.anchors.get(id) ?? index.initial;
  return { topic: topic === 'intro' ? index.initial : topic, job: null, showClosed: false };
}

function isClosed(job) {
  return ['closed', 'cancelled'].includes(job.dataset.state);
}

function buildIndex(view, sections) {
  const anchors = new Map();
  const jobs = new Map();
  for (const section of sections) {
    const topic = section.dataset.topic;
    if (section.id) anchors.set(section.id, topic);
    for (const element of section.querySelectorAll('[id]')) {
      anchors.set(element.id, topic);
      if (element.hasAttribute('data-job')) jobs.set(element.id, { topic, closed: isClosed(element) });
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

let showClosed = false;
let cleanup;

function bind(view) {
  const panel = document.querySelector('[data-doc-topics]');
  if (!panel) return;
  const details = panel.querySelector('[data-doc-topics-details]');
  const summary = panel.querySelector('[data-topic-current]');
  const links = panel.querySelectorAll('[data-topic-link]');
  const checkbox = view.querySelector('[data-topic-closed]');
  const sections = view.querySelectorAll('[data-topic-section]');
  if (!details || !summary || !links.length || !checkbox || !sections.length) return;

  const templates = panel.parentElement.dataset;
  const index = buildIndex(view, sections);
  const closedJobs = [...view.querySelectorAll('[data-job]')].filter(isClosed);
  const notes = view.querySelectorAll('[data-topic-closed-note]');
  const disclosure = bindDisclosure(panel, details);
  const controller = new AbortController();
  const { signal } = controller;
  cleanup = () => {
    controller.abort();
    disclosure.cleanup();
  };

  function render(topic) {
    for (const section of sections) hide(section, topic !== 'all' && section.dataset.topic !== topic);
    for (const job of closedJobs) hide(job, !showClosed);
    for (const note of notes) note.hidden = showClosed;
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
    const { topic, job, showClosed: reveal } = viewForHash(location.hash, index);
    if (reveal) showClosed = true;
    render(topic);
    const target = document.getElementById(hashId(location.hash));
    const row = job && target?.querySelector('details');
    if (row) row.open = true;
    return target && view.contains(target) && !target.hidden ? target : null;
  }

  window.addEventListener('hashchange', () => apply()?.scrollIntoView(), { signal });
  panel.addEventListener('click', (event) => {
    if (event.target.closest('[data-topic-link]') && !disclosure.isWide()) details.open = false;
  }, { signal });
  checkbox.addEventListener('change', () => {
    showClosed = checkbox.checked;
    const selected = viewForHash(location.hash, index);
    if (!showClosed && selected.showClosed) replaceHash(selected.topic);
    render(selected.topic);
  }, { signal });

  // Restoring open details during a live swap also queues toggle events.
  const open = new Set(view.querySelectorAll('details[open]'));
  view.addEventListener('toggle', ({ target }) => {
    const job = target.closest('[data-job][data-code]');
    if (!job || open.has(target) === target.open) return;
    if (target.open) open.add(target);
    else open.delete(target);
    const selected = viewForHash(location.hash, index);
    if (selected.topic !== job.closest('[data-topic-section]').dataset.topic) return;
    if (target.open) replaceHash(job.id);
    else if (selected.job === job.id) replaceHash(selected.topic);
  }, { capture: true, signal });

  view.addEventListener('beforematch', ({ target }) => {
    const section = target.closest('[data-topic-section]');
    if (!section || (section.dataset.topic === 'intro' && index.initial !== 'intro')) return;
    const job = target.closest('[data-job]');
    if (job && isClosed(job)) showClosed = true;
    const { topic } = viewForHash(location.hash, index);
    const next = topic === 'all' ? topic : section.dataset.topic;
    if (topic !== next) replaceHash(next);
    render(next);
  }, { capture: true, signal });
  return apply();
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
