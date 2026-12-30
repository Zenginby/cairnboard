import { normalizeSearch } from './search-text.js';

const PRIORITIES = ['urgent', 'important', 'low'];

/**
 * Filters board cards by text, project, priority and whether they need the owner.
 * Each filter's counts follow the other filters, so each pill shows what it would leave.
 * The '' key is the priority total for "All".
 * @param {Array<{ column: string, project?: string | null, priority?: string | null, text?: string,
 *   needs?: boolean }>} cards
 * @param {{ project?: string, priority?: string, query?: string, locale?: string, needs?: boolean }} [selection]
 * @param {string[]} [columnKeys]
 */
export function filterBoardCards(cards, selection = {}, columnKeys = []) {
  const locale = selection.locale || 'tr';
  const project = selection.project || '';
  const priority = selection.priority || '';
  const query = normalizeSearch(selection.query, locale);
  const counts = Object.fromEntries(columnKeys.map((key) => [key, 0]));
  const priorityCounts = Object.fromEntries(['', ...PRIORITIES].map((key) => [key, 0]));
  const needsCounts = Object.fromEntries(columnKeys.map((key) => [key, 0]));
  let needsTotal = 0;
  const visible = [];
  for (const card of cards) {
    if (project && (card.project || '') !== project) continue;
    if (query && !normalizeSearch(card.text || '', locale).includes(query)) continue;
    const matchesPriority = !priority || card.priority === priority;
    if (card.needs && matchesPriority) {
      needsTotal += 1;
      needsCounts[card.column] = (needsCounts[card.column] ?? 0) + 1;
    }
    if (selection.needs && !card.needs) continue;
    priorityCounts[''] += 1;
    if (card.priority) priorityCounts[card.priority] = (priorityCounts[card.priority] ?? 0) + 1;
    if (!matchesPriority) continue;
    visible.push(card);
    counts[card.column] = (counts[card.column] ?? 0) + 1;
  }
  return { visible, total: visible.length, counts, priorityCounts, needsTotal, needsCounts };
}

/**
 * The "3 cards · 3 columns" line; one card has its own template, because English spells it differently.
 * @param {{ template?: string, templateSingle?: string }} templates The summary element's dataset.
 * @param {number} total
 */
export function summaryText({ template, templateSingle }, total) {
  return ((total === 1 && templateSingle) || template || '{n}').replace('{n}', String(total));
}

/** @param {string} href Absolute URL of a board add-card link. @param {string} project */
export function cardAddHref(href, project) {
  const url = new URL(href);
  if (project) url.searchParams.set('project', project);
  else if (url.searchParams.has('project')) url.searchParams.delete('project');
  return `${url.pathname}${url.search}${url.hash}`;
}

// What a search matches: the title, the status values (not their labels) and the project and topic names.
function cardText(element) {
  const parts = [element.dataset.cardTitle ?? ''];
  for (const value of element.querySelectorAll('.card-value, .card-topic, .card-project')) {
    parts.push(value.textContent ?? '');
  }
  // Tags are not shown on the card, but a search for one (say "bekliyor") still finds it.
  parts.push(element.dataset.cardTags ?? '');
  return parts.join(' ');
}

function initBoardFilter() {
  const state = { project: '', priority: '', query: '', needs: false };

  const apply = () => {
    const toolbar = document.querySelector('[data-board-toolbar]');
    const board = document.querySelector('.board');
    if (!toolbar || !board) return;

    const search = toolbar.querySelector('[data-board-search]');
    const select = toolbar.querySelector('[data-board-project]');
    const priorityPills = [...toolbar.querySelectorAll('[data-filter-priority]')];
    const options = select instanceof HTMLSelectElement ? [...select.options] : [];
    if (state.project && !options.some((option) => option.value === state.project)) state.project = '';
    if (state.priority && !priorityPills.some((pill) => pill.dataset.filterPriority === state.priority)) {
      state.priority = '';
    }
    // A live update re-renders the toolbar; put the owner's choices back.
    if (search instanceof HTMLInputElement && search.value !== state.query) search.value = state.query;
    if (select instanceof HTMLSelectElement) {
      if (select.value !== state.project) select.value = state.project;
      for (const link of board.querySelectorAll('a.column-add')) {
        link.setAttribute('href', cardAddHref(link.href, state.project));
      }
    }
    const columns = [...board.querySelectorAll('[data-board-column]')];
    const columnKeys = columns.map((column) => column.dataset.columnKey || '');
    const cards = [];
    for (const column of columns) {
      const key = column.dataset.columnKey || '';
      for (const element of column.querySelectorAll('[data-board-card]')) {
        cards.push({
          element,
          column: key,
          project: element.dataset.cardProject || '',
          priority: element.dataset.cardPriority || '',
          text: cardText(element),
          needs: element.hasAttribute('data-card-needs'),
        });
      }
    }

    const active = Boolean(state.project || state.priority || normalizeSearch(state.query) || state.needs);
    board.toggleAttribute('data-needs-only', state.needs);
    const locale = document.documentElement.lang || 'tr';
    const result = filterBoardCards(cards, { ...state, locale }, columnKeys);
    const visibleSet = new Set(result.visible);

    for (const card of cards) {
      card.element.hidden = !visibleSet.has(card);
    }

    for (const pill of priorityPills) {
      const value = pill.dataset.filterPriority || '';
      pill.setAttribute('aria-pressed', String(value === state.priority));
      const count = pill.querySelector('[data-priority-count]');
      if (count) count.textContent = String(result.priorityCounts[value] ?? 0);
    }

    const needsPill = toolbar.querySelector('[data-filter-needs]');
    const needsLabel = needsPill?.dataset.needsLabel;
    for (const pill of [needsPill, ...board.querySelectorAll('[data-filter-needs]')]) {
      if (!pill) continue;
      const column = pill.closest('[data-board-column]');
      const count = column ? result.needsCounts[column.dataset.columnKey || ''] ?? 0 : result.needsTotal;
      pill.hidden = column ? count === 0 : !state.needs && !cards.some((card) => card.needs);
      pill.setAttribute('aria-pressed', String(state.needs));
      pill.setAttribute('aria-label', needsLabel.replace('{n}', String(count)));
      pill.querySelector('[data-needs-count]').textContent = String(count);
    }

    for (const column of columns) {
      const key = column.dataset.columnKey || '';
      const visibleCount = result.counts[key] ?? 0;
      const countEl = column.querySelector('[data-column-count]');
      const recentEl = column.querySelector('[data-column-recent]');
      const listEl = column.querySelector('[data-column-list]');
      const emptyEl = column.querySelector('[data-column-empty]');
      if (countEl) {
        countEl.textContent = String(active ? visibleCount : (column.dataset.columnTotal ?? visibleCount));
      }
      if (recentEl) recentEl.hidden = active;
      if (listEl) listEl.hidden = visibleCount === 0;
      if (emptyEl) {
        emptyEl.hidden = visibleCount > 0;
        emptyEl.textContent = state.needs ? emptyEl.dataset.emptyNeeds
          : active ? emptyEl.dataset.emptyFiltered : emptyEl.dataset.emptyDefault;
      }
    }

    const clear = toolbar.querySelector('[data-board-clear]');
    if (clear) clear.hidden = !active;

    const summaryEl = toolbar.querySelector('[data-board-summary]');
    if (summaryEl) {
      const total = active ? result.total : Number(summaryEl.dataset.totalCards ?? result.total);
      summaryEl.textContent = summaryText(summaryEl.dataset, total);
    }
  };

  document.addEventListener('input', (event) => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.matches('[data-board-search]')) return;
    state.query = event.target.value;
    apply();
  });

  document.addEventListener('change', (event) => {
    if (!(event.target instanceof HTMLSelectElement) || !event.target.matches('[data-board-project]')) return;
    state.project = event.target.value;
    apply();
  });

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[data-board-clear]')) {
      Object.assign(state, { project: '', priority: '', query: '', needs: false });
      apply();
      document.querySelector('[data-board-search]')?.focus();
      return;
    }
    const needsPill = event.target.closest('[data-filter-needs]');
    if (needsPill) {
      state.needs = !state.needs;
      apply();
      if (needsPill.hidden) document.querySelector('[data-board-search]')?.focus();
      return;
    }
    const pill = event.target.closest('[data-filter-priority]');
    if (!pill || !pill.closest('[data-board-toolbar]')) return;
    const next = pill.dataset.filterPriority || '';
    state.priority = next && state.priority === next ? '' : next;
    apply();
  });

  // Escape in a filled search box empties it; the next Escape leaves the box.
  document.addEventListener('keydown', (event) => {
    const field = event.target;
    if (event.key !== 'Escape' || !(field instanceof HTMLInputElement) || !field.matches('[data-board-search]')) return;
    if (field.value) {
      event.preventDefault();
      state.query = '';
      apply();
    } else {
      field.blur();
    }
  });

  document.addEventListener('live:updated', apply);
  document.addEventListener('board:changed', apply);
  apply();
}

if (typeof document !== 'undefined') initBoardFilter();
