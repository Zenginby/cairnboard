import { showDialog } from '../_shared/components.js';
import { $, el, loadData, setupUI, renderState } from '../_shared/app-ui.js';

// Frozen reference for /pomodoro (the optional Pomodoro workspace). Plan on the left, dial in the centre, the grouped
// task list on the right. Timer, plan and filters live in this page's memory only; nothing is written.
const priorities = { urgent: 'Acil', important: 'Önemli', low: 'Düşük', none: 'Önceliksiz' };
const priorityRank = { urgent: 0, important: 1, low: 2, none: 3 };
// Cards in progress come first, then the to-do column; each group opens with a short first set.
const groups = { doing: 'Sürüyor', todo: 'Yapılacak' };
const firstSet = 5;
const phaseNames = { focus: 'Odak', shortBreak: 'Mola', longBreak: 'Uzun mola' };
const field = { focus: 'focusMinutes', shortBreak: 'breakMinutes', longBreak: 'longBreakMinutes' };
const limits = { focusMinutes: [1, 180], breakMinutes: [1, 60], longBreakMinutes: [1, 90], longBreakEvery: [2, 12] };
const statusText = { idle: 'HAZIR OLDUĞUNDA', running: 'DEVAM EDİYOR', paused: 'DURAKLATILDI', complete: 'OTURUM TAMAMLANDI' };
// The real page has no empty or loading state; these follow the prototype convention (see README).
const copy = {
  empty: ['Panoda bekleyen görev yok', 'Pomodoro bekleyen ve yapılan kartları listeler. Panoya bir kart ekleyince burada görünür.', 'Panoyu aç'],
  loading: ['Görevler yükleniyor', 'Panodaki bekleyen ve yapılan kartlar okunuyor.'],
  error: ['Görevler okunamadı', 'Pano okunamadı. Veri klasörüne erişimi kontrol edip yeniden dene.'],
};
const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attributes = {}) => {
  const node = document.createElementNS(SVG, tag);
  Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, String(value)));
  return node;
};
const clockText = (ms) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};
const timeFormat = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });

let data;
let ui;
let page;
let ticker;
let panels;
const sort = { key: 'board', reverse: false };
const expanded = new Set();
const hiddenProjects = new Set();
let openItem = null;

// "100 açık kart": the sample's open cards plus numbered ones made from the fixture's templates.
function manyCards() {
  const open = data.cards.filter((card) => ['planned', 'doing'].includes(card.status));
  return Array.from({ length: 100 - open.length }, (_, index) => {
    const [projectId, title] = data.many[index % data.many.length];
    return { id: `card-many-${index}`, projectId, title: title.replace('{n}', String(Math.floor(index / data.many.length) + 1)),
      status: index % 14 === 3 ? 'doing' : 'planned', priority: ['', 'important', '', 'low', ''][index % 5] };
  });
}
function freshPage(value) {
  const long = value === 'long';
  const cards = value === 'many' ? [...data.cards, ...manyCards()] : data.cards;
  const tasks = cards.filter((card) => ['planned', 'doing'].includes(card.status)).map((card) => {
    const project = data.projects.find((item) => item.id === card.projectId);
    return { id: card.id, title: long && card.id === 'card-41' ? data.longTitle : card.title,
      role: card.status === 'doing' ? 'doing' : 'todo', priority: card.priority || 'none',
      projectId: project?.id || 'unassigned', project: project?.name || 'Projesiz', done: false };
  });
  return { tasks, plan: structuredClone(data.plan), selected: data.plan[0]?.id || null, phase: 'focus', status: 'idle',
    remaining: 0, endsAt: 0, completed: 0,
    prefs: { focusMinutes: 25, breakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4, autoBreak: false,
      autoFocus: false, hideTasks: false } };
}

// Dial: one turn is one hour; up to three coats of the same colour show 61-180 minutes.
function buildDial() {
  const art = $('#dial-art');
  const layers = svg('g', { class: 'focus-hour-layers' });
  layers.append(svg('circle', { class: 'focus-dial-face', cx: 160, cy: 160, r: 110 }));
  [0, 1, 2].forEach((turn) => layers.append(svg('path', { class: 'focus-sector', 'data-sector': turn })));
  art.append(layers);
  for (let i = 0; i < 60; i++) {
    art.append(svg('line', { class: `focus-tick${i % 5 === 0 ? ' major' : ''}`, x1: 160, y1: i % 5 === 0 ? 19 : 24, x2: 160, y2: 31, transform: `rotate(${i * 6} 160 160)` }));
  }
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6;
    const mark = svg('text', { class: 'focus-mark', x: (160 + Math.sin(angle) * 125).toFixed(1), y: (160 - Math.cos(angle) * 125).toFixed(1), 'text-anchor': 'middle', 'dominant-baseline': 'central' });
    mark.textContent = String(i * 5);
    art.append(mark);
  }
  const hand = svg('g', { class: 'focus-hand', id: 'dial-hand' });
  hand.append(svg('line', { x1: 160, y1: 174, x2: 160, y2: 60 }), svg('circle', { cx: 160, cy: 160, r: 10 }), svg('circle', { class: 'focus-hand-cap', cx: 160, cy: 160, r: 5 }));
  art.append(hand);
}
function paintDial(minutes) {
  $('#dial-hand').style.transform = `rotate(${minutes * 6}deg)`;
  document.querySelectorAll('[data-sector]').forEach((node, turn) => {
    const fill = Math.max(0, Math.min(1, (minutes - turn * 60) / 60));
    const radians = fill * 2 * Math.PI;
    const x = (160 + Math.sin(radians) * 110).toFixed(2);
    const y = (160 - Math.cos(radians) * 110).toFixed(2);
    node.setAttribute('d', fill === 0 ? '' : fill === 1 ? 'M160 50 A110 110 0 1 1 160 270 A110 110 0 1 1 160 50 Z' : `M160 160 L160 50 A110 110 0 ${fill > 0.5 ? 1 : 0} 1 ${x} ${y} Z`);
  });
}

// Panels stay in their grid slots until they have slid behind the dial, as in src/scripts/focus-panels.js.
function createPanels(root) {
  const timer = root.querySelector('.focus-timer');
  const list = [...root.querySelectorAll('.focus-plan, .focus-tasks')];
  let hidden;
  let revision = 0;
  const position = () => {
    if (list.some((panel) => panel.hidden)) return;
    list.forEach((panel) => {
      panel.style.setProperty('--focus-panel-x', `${timer.offsetLeft + (timer.offsetWidth - panel.offsetWidth) / 2 - panel.offsetLeft}px`);
      panel.style.setProperty('--focus-panel-y', `${timer.offsetTop - panel.offsetTop}px`);
    });
  };
  const settle = (version) => {
    if (version !== revision) return;
    const moving = list.flatMap((panel) => panel.getAnimations()).filter((animation) => animation.playState !== 'finished');
    if (moving.length) void Promise.allSettled(moving.map((animation) => animation.finished)).then(() => settle(version));
    else if (hidden) {
      list.forEach((panel) => { panel.hidden = true; });
      root.dataset.panelsCollapsed = 'true';
    }
  };
  new ResizeObserver(position).observe(root.querySelector('.focus-columns'));
  return (hide, instant = false) => {
    if (hide === hidden && !instant) return;
    hidden = hide;
    const version = ++revision;
    list.forEach((panel) => {
      panel.inert = hide;
      panel.setAttribute('aria-hidden', String(hide));
    });
    if (instant) {
      root.dataset.tasksHidden = String(hide);
      root.dataset.panelsCollapsed = String(hide);
      list.forEach((panel) => { panel.hidden = hide; });
      position();
      return;
    }
    if (!hide) {
      root.dataset.panelsCollapsed = 'false';
      list.forEach((panel) => { panel.hidden = false; });
    }
    position();
    // Establish the tucked-away position before panels restored from display: none are revealed.
    list.forEach((panel) => getComputedStyle(panel).transform);
    root.dataset.tasksHidden = String(hide);
    settle(version);
  };
}

const active = () => ['running', 'paused'].includes(page.status);
const minutesFor = (phase = page.phase) => page.prefs[field[phase]];
const remaining = () => (page.status === 'running' ? page.endsAt - Date.now()
  : page.status === 'paused' ? page.remaining : page.status === 'complete' ? 0 : minutesFor() * 60_000);
const planItem = (id) => page.plan.find((item) => item.id === id);
const taskOf = (id) => page.tasks.find((task) => task.id === id);
const pending = (item) => !taskOf(item.id)?.done && item.done < item.target;
const startsFocus = () => (page.status === 'complete' ? page.phase !== 'focus' : page.phase === 'focus');

// Keep an unfinished selected task until its target is reached, then continue in plan order.
function nextTask() {
  const index = page.plan.findIndex((item) => item.id === page.selected);
  if (index >= 0 && pending(page.plan[index])) return page.selected;
  return [...page.plan.slice(index + 1), ...page.plan.slice(0, index + 1)].find(pending)?.id ?? null;
}
const planFinished = () => startsFocus() && page.plan.length > 0 && !nextTask();

function setMinutes(value, announce = false) {
  if (active()) return;
  // Changing the length leaves a finished phase and readies the shown one again.
  if (page.status === 'complete') stop();
  const key = field[page.phase];
  const [min, max] = limits[key];
  page.prefs[key] = Math.max(min, Math.min(max, Math.round(value)));
  render();
  if (announce) ui.announce(`${page.prefs[key]} dakika.`);
}
function renderTimer() {
  const { status } = page;
  const left = remaining();
  const max = limits[field[page.phase]][1];
  paintDial(status === 'idle' ? minutesFor() : left / 60_000);
  const dial = $('#dial');
  dial.setAttribute('aria-valuenow', String(Math.round(minutesFor())));
  dial.setAttribute('aria-valuetext', `${Math.round(minutesFor())} Dakika`);
  dial.setAttribute('aria-valuemax', String(max));
  dial.setAttribute('aria-disabled', String(active()));
  $('#clock').textContent = clockText(left);
  const minutes = $('#minutes');
  if (document.activeElement !== minutes) minutes.value = String(minutesFor());
  minutes.max = String(max);
  minutes.disabled = active();
  document.querySelectorAll('[data-preset]').forEach((node) => { node.disabled = active() || page.phase !== 'focus'; });
  document.querySelectorAll('[data-phase]').forEach((node) => {
    node.setAttribute('aria-pressed', String(node.dataset.phase === page.phase));
    node.disabled = active();
  });
  $('#timer-status').textContent = statusText[status];
  const end = $('#end-time');
  end.hidden = status !== 'running';
  end.textContent = status === 'running' ? `Bitiş: ${timeFormat.format(page.endsAt)}` : '';
  const start = $('#start');
  const finished = planFinished();
  start.hidden = active();
  start.disabled = finished;
  start.textContent = finished ? 'Plan tamamlandı' : startsFocus() ? 'Odağı başlat' : 'Molayı başlat';
  $('#pause').hidden = status !== 'running';
  $('#resume').hidden = status !== 'paused';
  const awaitingBreak = page.phase === 'focus' && status === 'complete';
  const inBreak = page.phase !== 'focus' && status !== 'complete';
  $('#skip-break').hidden = !awaitingBreak && !inBreak;
  const nav = $('#nav-clock');
  nav.hidden = !active();
  nav.textContent = clockText(left);
  document.querySelectorAll('[data-pref]').forEach((input) => {
    input.disabled = (Object.hasOwn(limits, input.dataset.pref) && active()) || (input.dataset.pref === 'comment' && !page.selected);
  });
  // Both side panels step aside while a phase runs, or always with "Görev panellerini gizle".
  panels(status === 'running' || page.prefs.hideTasks);
}
function tick() {
  if (page.status !== 'running') return;
  if (remaining() > 0) renderTimer();
  else finish();
}
function run() {
  page.endsAt = Date.now() + (page.remaining || minutesFor() * 60_000);
  page.remaining = 0;
  page.status = 'running';
  clearInterval(ticker);
  ticker = setInterval(tick, 1000);
}
function start() {
  if (!['idle', 'complete'].includes(page.status)) return;
  if (page.status === 'complete') {
    page.phase = page.phase === 'focus' ? (page.completed % page.prefs.longBreakEvery === 0 ? 'longBreak' : 'shortBreak') : 'focus';
  }
  if (page.phase === 'focus') {
    const id = nextTask();
    // A finished plan must not quietly start a focus with no task.
    if (!id && page.plan.length) {
      page.status = 'idle';
      page.selected = null;
      render();
      return;
    }
    page.selected = id;
  }
  page.remaining = 0;
  run();
  render();
  ui.announce(`${phaseNames[page.phase]} başladı.`);
}
function pause() {
  page.remaining = remaining();
  page.status = 'paused';
  clearInterval(ticker);
  render();
  ui.announce('Duraklatıldı.');
}
function stop() {
  clearInterval(ticker);
  page.status = 'idle';
  page.remaining = 0;
}
// When the control that had focus disappears, move it to Start, or to Odak when Start is disabled.
function focusStart() {
  ($('#start').hidden || $('#start').disabled ? $('[data-phase="focus"]') : $('#start')).focus();
}
function finish() {
  clearInterval(ticker);
  const hadFocus = document.activeElement === $('#pause');
  const focus = page.phase === 'focus';
  if (focus) {
    page.completed += 1;
    const item = planItem(page.selected);
    if (item) item.done += 1;
  }
  page.status = 'complete';
  page.remaining = 0;
  render();
  ui.announce(focus ? 'Odak tamamlandı.' : 'Mola bitti.');
  if (focus ? page.prefs.autoBreak : page.prefs.autoFocus) start();
  if (hadFocus && $('#pause').hidden) focusStart();
}
function skipBreak() {
  if (page.phase === 'focus' && page.status !== 'complete') return;
  stop();
  page.phase = 'focus';
  start();
}

// Re-rendering rebuilds rows; keep keyboard focus on the same control by its key.
function keepFocus(fn) {
  const key = document.activeElement?.dataset?.key;
  fn();
  if (!key) return;
  const node = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  if (node && !node.disabled && node !== document.activeElement) node.focus();
}
function keyed(node, key) {
  node.dataset.key = key;
  return node;
}
function focusKey(...keys) {
  for (const key of keys) {
    const node = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (node && !node.disabled && !node.hidden) { node.focus(); return; }
  }
}
function renderPlan() {
  const list = $('#plan-list');
  list.replaceChildren();
  const target = page.plan.reduce((sum, item) => sum + item.target, 0);
  const done = page.plan.reduce((sum, item) => sum + item.done, 0);
  $('#plan-summary').textContent = page.plan.length ? `${done}/${target} pomodoro · ${target * page.prefs.focusMinutes} dk` : '';
  $('#plan-empty').hidden = page.plan.length > 0;
  $('#plan-hint').hidden = Boolean(page.selected) || !page.plan.some(pending);
  page.plan.forEach((item, index) => {
    const task = taskOf(item.id);
    if (!task) return;
    const row = el('li', 'focus-plan-item');
    row.dataset.selected = String(page.selected === item.id);
    row.dataset.finished = String(item.done >= item.target);
    row.dataset.cardDone = String(task.done);
    const current = page.selected === item.id;
    const choose = keyed(el('button', 'focus-task-select'), `plan-select:${item.id}`);
    choose.type = 'button';
    const open = openItem === item.id;
    choose.setAttribute('aria-expanded', String(open));
    const dot = el('span', 'focus-task-dot');
    dot.setAttribute('aria-hidden', 'true');
    const text = el('span', 'focus-plan-text');
    const meta = el('span', 'focus-plan-meta');
    if (current) meta.append(el('span', 'focus-plan-current', 'Sayaçta'), ' · ');
    if (task.done) meta.append(el('span', 'focus-plan-status', 'Kart tamamlandı'));
    else if (item.done >= item.target) meta.append(el('span', 'focus-plan-status', `Hedef doldu, ${item.done}/${item.target}`));
    else meta.append(`${item.done}/${item.target} pomodoro`);
    meta.append(` · ${task.project}`);
    text.append(el('span', 'focus-plan-name', task.title), meta);
    const chevron = el('span', 'focus-plan-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    choose.append(dot, text, chevron);
    choose.addEventListener('click', () => openPlanItem(item.id));
    row.append(choose);
    if (open) row.append(planOptions(item, task, index));
    list.append(row);
  });
}
// One plan item's options, opened by its "⋯"; every action is written out.
function planOptions(item, task, index) {
  const box = el('div', 'focus-plan-options');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', `Seçenekler: ${task.title}`);
  const action = (text, name, handler, disabled = false) => {
    const node = keyed(el('button', 'focus-plan-action', text), `${name}:${item.id}`);
    Object.assign(node, { type: 'button', disabled });
    node.addEventListener('click', handler);
    return node;
  };
  if (!task.done) {
    const goal = el('div', 'focus-plan-goal');
    const step = (text, label, change, disabled) => {
      const node = action(text, `plan-goal${change}`, () => {
        item.target += change;
        keepFocus(render);
        ui.announce(`Hedef ${item.target} pomodoro.`);
        // At a limit the pressed button is disabled; continue on the other one.
        if (!document.activeElement?.dataset?.key) focusKey(`plan-goal${-change}:${item.id}`);
      }, disabled);
      node.setAttribute('aria-label', label);
      return node;
    };
    goal.append(el('span', '', 'Hedef'), step('−', 'Hedefi azalt', -1, item.target <= 1),
      el('span', 'focus-plan-goal-value', String(item.target)), step('+', 'Hedefi artır', 1, item.target >= 24));
    box.append(goal, action('Kartı tamamla', 'plan-complete', () => confirmComplete(task)));
  }
  box.append(action('Yukarı taşı', 'plan-up', () => {
    page.plan.splice(index - 1, 0, page.plan.splice(index, 1)[0]);
    render();
    ui.announce(`Bugünün planında ${task.title} taşındı.`);
    focusKey(`plan-up:${item.id}`, `plan-select:${item.id}`);
  }, index === 0), action('Bugünden çıkar', 'plan-remove', () => {
    const next = page.plan[index + 1] ?? page.plan[index - 1];
    openItem = null;
    removeToday(task);
    if (next) focusKey(`plan-select:${next.id}`); else $('#search').focus();
  }));
  return box;
}
function confirmComplete(task) {
  const content = [el('p', '', `Bu görev tamamlandı yapılsın mı? “${task.title}”`)];
  const current = page.selected === task.id && page.phase === 'focus' && active();
  if (current) content.push(el('p', 'muted', 'Bitmemiş odak süresi, tamamlanma sayısı artırılmadan iptal edilir.'));
  ui.open('Kartı tamamla', content, () => {
    task.done = true;
    if (current) stop();
    if (page.selected === task.id) page.selected = null;
    render();
    ui.announce('Kart tamamlandı');
    // The ✓ button is gone; give focus to the next open plan item, else the search box.
    $('#editor').addEventListener('close', () => {
      const next = page.plan.find((item) => item.id !== task.id && !taskOf(item.id)?.done);
      if (active()) $(page.status === 'running' ? '#pause' : '#resume').focus();
      else if (next) focusKey(`plan-select:${next.id}`);
      else $('#search').focus();
    }, { once: true });
  }, false, 'Tamamla');
}
// Pressing a row opens its options and, while no phase is active, puts the task on the timer; pressing it again closes.
function openPlanItem(id) {
  openItem = openItem === id ? null : id;
  if (openItem && !active() && !taskOf(id).done) page.selected = id;
  keepFocus(render);
}

// The timer's task is chosen in today's plan; with none chosen, the first task added becomes it.
function addToday(task) {
  page.plan.push({ id: task.id, target: 1, done: 0 });
  const chosen = !page.selected && !active();
  if (chosen) page.selected = task.id;
  keepFocus(render);
  ui.announce(`Bugünün planına ${task.title} eklendi.${chosen ? ' Sayaçtaki görev bu.' : ''}`);
}
function removeToday(task) {
  page.plan.splice(page.plan.findIndex((item) => item.id === task.id), 1);
  if (page.selected === task.id && !active()) page.selected = null;
  keepFocus(render);
  ui.announce(`Bugünün planından ${task.title} çıkarıldı.`);
}

const isHidden = (task) => hiddenProjects.has(task.projectId);
const openTasks = () => page.tasks.filter((task) => !task.done);
function matchingTasks() {
  const query = $('#search').value.trim().toLocaleLowerCase('tr');
  const project = $('#filter-project').value;
  const status = $('#filter-status').value;
  const priority = $('#filter-priority').value;
  const byTitle = (a, b) => a.title.localeCompare(b.title, 'tr');
  const order = {
    board: () => 0,
    priority: (a, b) => priorityRank[a.priority] - priorityRank[b.priority] || byTitle(a, b),
    title: byTitle,
    project: (a, b) => a.project.localeCompare(b.project, 'tr') || byTitle(a, b),
  }[sort.key];
  const shown = openTasks()
    .filter((task) => !isHidden(task) || $('#show-hidden').checked)
    .filter((task) => !query || `${task.title} ${task.project}`.toLocaleLowerCase('tr').includes(query))
    .filter((task) => (!project || task.projectId === project) && (!status || task.role === status) && (!priority || task.priority === priority))
    .sort(order);
  return sort.reverse ? shown.reverse() : shown;
}
function taskRow(task) {
  const row = el('li', 'focus-task');
  row.dataset.excluded = String(isHidden(task));
  const info = el('div', 'focus-task-info');
  const meta = el('p', 'focus-task-meta', task.project);
  if (task.priority !== 'none') meta.append(' · ', el('span', `focus-priority-${task.priority}`, priorities[task.priority]));
  info.append(el('p', 'focus-task-title', task.title), meta);
  const planned = Boolean(planItem(task.id));
  const today = keyed(el('button', 'focus-today', planned ? 'Bugün' : 'Bugüne ekle'), `today:${task.id}`);
  today.type = 'button';
  today.dataset.planned = String(planned);
  if (planned) {
    const tick = el('span', '', '✓ ');
    tick.setAttribute('aria-hidden', 'true');
    today.prepend(tick);
  }
  today.setAttribute('aria-label', `${planned ? 'Bugün planında, çıkar' : 'Bugüne ekle'}: ${task.title}`);
  today.addEventListener('click', () => (planned ? removeToday(task) : addToday(task)));
  row.append(info, today);
  return row;
}
function renderGroup(role, tasks) {
  const section = el('section', 'focus-group');
  const heading = el('h3', 'focus-group-title', groups[role]);
  heading.id = `group-${role}`;
  heading.append(' ', el('span', 'focus-group-count', String(tasks.length)));
  section.setAttribute('aria-labelledby', heading.id);
  const list = el('ul', 'focus-task-list');
  list.append(...(expanded.has(role) ? tasks : tasks.slice(0, firstSet)).map(taskRow));
  section.append(heading, list);
  if (tasks.length > firstSet) {
    const open = expanded.has(role);
    const more = keyed(el('button', 'focus-more', open ? 'Daha az göster' : `${tasks.length - firstSet} görev daha göster`), `more:${role}`);
    more.type = 'button';
    more.setAttribute('aria-expanded', String(open));
    more.addEventListener('click', () => {
      if (open) expanded.delete(role); else expanded.add(role);
      renderTasks();
      // Opening continues at the first new task; closing returns to the button.
      focusKey(open ? `more:${role}` : `today:${tasks[firstSet].id}`);
    });
    section.append(more);
  }
  return section;
}
function renderFilters() {
  const chips = ['#filter-project', '#filter-status', '#filter-priority'].filter((id) => $(id).value)
    .map((id) => [$(id).selectedOptions[0].textContent, () => { $(id).value = ''; }]);
  if ($('#show-hidden').checked) chips.push(['Gizlenenler görünüyor', () => { $('#show-hidden').checked = false; }]);
  else if (hiddenProjects.size) {
    chips.push([`${hiddenProjects.size} proje gizli`, () => {
      hiddenProjects.clear();
      document.querySelectorAll('#project-visibility input').forEach((box) => { box.checked = true; });
    }]);
  }
  const list = $('#active-filters');
  list.hidden = chips.length === 0;
  list.replaceChildren(...chips.map(([text, clear]) => {
    const item = el('li');
    const chip = el('button', 'focus-filter-chip', text);
    chip.type = 'button';
    chip.setAttribute('aria-label', `Filtreyi kaldır: ${text}`);
    const cross = el('span', '', '×');
    cross.setAttribute('aria-hidden', 'true');
    chip.append(cross);
    chip.addEventListener('click', () => { clear(); renderTasks(); ($('#active-filters button') ?? $('#filter-toggle')).focus(); });
    item.append(chip);
    return item;
  }));
  const count = $('#filter-count');
  count.hidden = chips.length === 0;
  count.textContent = String(chips.length);
  $('#filter-toggle').setAttribute('aria-label', chips.length ? `Filtre, ${chips.length} açık` : 'Filtre');
}
function renderTasks() {
  const shown = matchingTasks();
  $('#task-groups').replaceChildren(...Object.keys(groups).map((role) => [role, shown.filter((task) => task.role === role)])
    .filter(([, tasks]) => tasks.length).map(([role, tasks]) => renderGroup(role, tasks)));
  $('#list-empty').hidden = shown.length > 0;
  const hidden = openTasks().filter(isHidden).length;
  $('#task-count').textContent = `${shown.length} görev${hidden ? ` · ${hidden} gizli` : ''}`;
  renderFilters();
}
function render() {
  renderPlan();
  renderTasks();
  renderTimer();
}

// A click stays within the current hour; dragging winds on across noon (dialSelection and dialMinutes).
function setupDial() {
  const dial = $('#dial');
  let drag = null;
  const angleAt = (event) => {
    const box = dial.getBoundingClientRect();
    const degrees = Math.atan2(event.clientX - (box.left + box.width / 2), (box.top + box.height / 2) - event.clientY) * 180 / Math.PI;
    return (degrees + 360) % 360;
  };
  const max = () => limits[field[page.phase]][1];
  dial.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || active()) return;
    dial.focus();
    const angle = angleAt(event);
    const previous = minutesFor();
    const turn = Math.max(0, Math.min(Math.ceil(max() / 60) - 1, Math.floor(previous / 60)));
    const part = angle < 1e-7 && (turn + 1) * 60 <= max() && previous - turn * 60 >= 30 ? 60 : angle / 6;
    drag = { angle, minutes: Math.max(1, Math.min(max(), turn * 60 + part)) };
    dial.dataset.dragging = '';
    dial.setPointerCapture(event.pointerId);
    setMinutes(drag.minutes);
  });
  dial.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const angle = angleAt(event);
    let delta = angle - drag.angle;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    drag = { angle, minutes: Math.max(1, Math.min(max(), drag.minutes + delta / 6)) };
    setMinutes(drag.minutes);
  });
  const release = () => {
    if (!drag) return;
    drag = null;
    delete dial.dataset.dragging;
    ui.announce(`${minutesFor()} dakika.`);
  };
  dial.addEventListener('pointerup', release);
  dial.addEventListener('pointercancel', release);
  dial.addEventListener('keydown', (event) => {
    const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 }[event.key];
    if (step === undefined && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    setMinutes(event.key === 'Home' ? 1 : event.key === 'End' ? max() : minutesFor() + step, true);
  });
}
function setupControls() {
  $('#minutes').addEventListener('change', (event) => {
    const value = Number(event.target.value);
    const [min, max] = limits[field[page.phase]];
    if (Number.isFinite(value) && value >= min && value <= max) setMinutes(value, true);
    else { event.target.value = String(minutesFor()); ui.announce('İzin verilen süre aralığını kontrol et.'); }
  });
  document.querySelectorAll('[data-preset]').forEach((node) => node.addEventListener('click', () => setMinutes(Number(node.dataset.preset), true)));
  document.querySelectorAll('[data-phase]').forEach((node) => node.addEventListener('click', () => {
    if (active()) return;
    stop();
    page.phase = node.dataset.phase;
    render();
  }));
  $('#start').addEventListener('click', () => { start(); if (page.status === 'running') $('#pause').focus(); });
  $('#pause').addEventListener('click', () => { pause(); $('#resume').focus(); });
  $('#resume').addEventListener('click', () => { run(); render(); $('#pause').focus(); });
  $('#reset').addEventListener('click', () => { stop(); render(); $('#start').focus(); ui.announce('Sayaç sıfırlandı.'); });
  // Skipping a break starts the next planned focus at once; it never counts as a finished focus.
  $('#skip-break').addEventListener('click', () => { skipBreak(); if (page.status === 'running') $('#pause').focus(); else focusStart(); });
  $('#filter-toggle').addEventListener('click', () => {
    const open = $('#filter-panel').hidden;
    $('#filter-panel').hidden = !open;
    $('#filter-toggle').setAttribute('aria-expanded', String(open));
  });
  ['#search', '#filter-project', '#filter-status', '#filter-priority', '#show-hidden']
    .forEach((id) => $(id).addEventListener('input', renderTasks));
  $('#sort').addEventListener('change', (event) => { sort.key = event.target.value; renderTasks(); });
  $('#reverse').addEventListener('click', (event) => {
    sort.reverse = !sort.reverse;
    event.currentTarget.setAttribute('aria-pressed', String(sort.reverse));
    renderTasks();
  });
  $('#clear-filters').addEventListener('click', () => {
    clearFilters();
    renderTasks();
    $('#search').focus();
  });
}
function clearFilters() {
  ['#search', '#filter-project', '#filter-status', '#filter-priority'].forEach((id) => { $(id).value = ''; });
  $('#show-hidden').checked = false;
  hiddenProjects.clear();
  document.querySelectorAll('#project-visibility input').forEach((box) => { box.checked = true; });
}
// The project filter lists only projects that have tasks on this page.
function fillProjects() {
  const select = $('#filter-project');
  select.replaceChildren(new Option('Bütün projeler', ''));
  const seen = new Map(page.tasks.map((task) => [task.projectId, task.project]));
  [...seen].filter(([id]) => id !== 'unassigned').sort((a, b) => a[1].localeCompare(b[1], 'tr'))
    .forEach(([id, name]) => select.append(new Option(name, id)));
  if (seen.has('unassigned')) select.append(new Option('Projesiz', 'unassigned'));
  $('#project-visibility').replaceChildren(...[...seen].filter(([id]) => id !== 'unassigned').map(([id, name]) => {
    const label = el('label', 'focus-check');
    const box = el('input');
    Object.assign(box, { type: 'checkbox', checked: true });
    box.addEventListener('change', () => { if (box.checked) hiddenProjects.delete(id); else hiddenProjects.add(id); renderTasks(); });
    label.append(box, ` ${name}`);
    return label;
  }));
}
function setupSettings() {
  const dialog = $('#focus-settings');
  const art = $('#dial-art');
  ['#dial-color', '#hand-color'].forEach((id) => {
    const select = $(id);
    const key = id === '#dial-color' ? 'dialColor' : 'handColor';
    for (let tone = 1; tone <= 8; tone++) select.append(new Option(`Renk ${tone}`, `tone-${tone}`));
    select.value = `tone-${select.dataset.tones}`;
    art.dataset[key] = select.value;
    select.addEventListener('change', () => { art.dataset[key] = select.value; });
  });
  $('#focus-motion').addEventListener('change', (event) => { $('#screen-content').dataset.focusMotion = event.target.value; });
  dialog.querySelectorAll('[data-pref]').forEach((input) => input.addEventListener('change', () => {
    const key = input.dataset.pref;
    if (Object.hasOwn(limits, key)) {
      const [min, max] = limits[key];
      const value = Math.round(Number(input.value));
      if (Number.isFinite(value) && value >= min && value <= max && !active()) page.prefs[key] = value;
      input.value = String(page.prefs[key]);
      render();
    } else if (key === 'autoBreak' || key === 'autoFocus') page.prefs[key] = input.checked;
  }));
  $('#hide-tasks').addEventListener('change', (event) => { page.prefs.hideTasks = event.target.checked; renderTimer(); });
  $('#focus-settings-open').addEventListener('click', () => {
    dialog.querySelectorAll('[data-pref]').forEach((input) => {
      if (Object.hasOwn(limits, input.dataset.pref)) input.value = String(page.prefs[input.dataset.pref]);
    });
    showDialog(dialog);
    dialog.querySelector('input:not(:disabled), select')?.focus({ preventScroll: true });
  });
  dialog.addEventListener('close', () => $('#focus-settings-open').focus());
}

function setState(value) {
  clearInterval(ticker);
  $('#prototype-state').value = value;
  page = freshPage(value);
  expanded.clear();
  openItem = null;
  $('#hide-tasks').checked = false;
  dialogReset();
  fillProjects();
  clearFilters();
  $('#nav-clock').hidden = true;
  renderState(['empty', 'loading', 'error'].includes(value) ? value : 'full', () => setState('full'), () => { location.href = '../board/'; }, copy);
  if (['empty', 'loading', 'error'].includes(value)) return;
  const running = value === 'running';
  if (running) {
    page.remaining = 24 * 60_000 + 12_000;
    run();
  }
  panels(running, true);
  render();
}
function dialogReset() {
  $('#focus-settings').querySelectorAll('input[type="checkbox"][data-pref]').forEach((input) => { input.checked = false; });
}

async function main() {
  try {
    data = await loadData('data.json');
    ui = setupUI(data, () => {}, () => {});
    // The real page turns off the quick-note button and the pinned rail.
    document.querySelector('.quick-note-fab')?.remove();
    panels = createPanels($('#screen-content'));
    buildDial();
    setupDial();
    setupControls();
    setupSettings();
    $('#prototype-state').addEventListener('change', (event) => setState(event.target.value));
    setState('full');
  } catch {
    renderState('error', () => location.reload(), null, copy);
  }
}
main();
