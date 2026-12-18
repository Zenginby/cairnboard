import { dialLayers, dialMinutes, dialSelection, duration, formatClock, isActive, LIMITS, pause, remaining, reset,
  resume, setPhase, skipBreak, start, updatePrefs } from './focus-state.js';
import { getTimer } from './focus-runtime.js';
import { toast } from './toast.js';
import { createPlanner } from './focus-planner.js';
import { createPanels } from './focus-panels.js';
import { dayItems, localDay, nextTask, reconcileTasks } from './focus-plan.js';

const root = document.querySelector('[data-focus-workspace]');
const timer = getTimer();
if (root && timer) {
  const one = (selector) => root.querySelector(selector);
  const all = (selector) => [...root.querySelectorAll(selector)];
  const texts = one('[data-focus-copy]').dataset;
  const dial = one('[data-focus-dial]');
  const art = one('.focus-art');
  const clock = one('[data-focus-clock]');
  const minutesInput = one('[data-focus-minutes]');
  const dialog = one('[data-focus-settings]');
  const settingsOpener = document.querySelector('[data-focus-settings-open]');
  const rows = all('[data-focus-task]');
  const tasks = new Map([...rows, ...all('[data-focus-closed-task]')].map((row) => [row.dataset.taskId, row.dataset]));
  const collator = new Intl.Collator(root.dataset.lang, { numeric: true, sensitivity: 'base' });
  const timeFormat = new Intl.DateTimeFormat(root.dataset.lang, { hour: '2-digit', minute: '2-digit' });
  const phaseField = (s) => ({ focus: 'focusMinutes', shortBreak: 'breakMinutes',
    longBreak: 'longBreakMinutes' })[s.phase];
  let query = '';
  let tableSignature = '';
  let dragging = null;
  const pendingPrefs = new Set();
  const setText = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const view = (changes) => timer.update((s) => ({ ...s, view: { ...s.view, ...changes } }));
  const prefs = (changes) => timer.update((s) => updatePrefs(s, changes));
  const startsFocus = (s) => s.status === 'complete' ? s.phase !== 'focus' : s.phase === 'focus';

  function showMinutes(value) {
    minutesInput.setCustomValidity('');
    minutesInput.value = String(value);
  }

  const planner = createPlanner({ root, timer, tasks, texts, active: isActive,
    changed: () => { tableSignature = ''; } });
  const panels = createPanels(root);

  function paintDial(value) {
    const angle = value * 6;
    one('[data-focus-hand]').style.transform = 'rotate(' + angle + 'deg)';
    const layers = dialLayers(value);
    all('[data-focus-sector]').forEach((node, index) => {
      const fill = layers[index];
      const radians = fill * 2 * Math.PI;
      const x = 160 + Math.sin(radians) * 110;
      const y = 160 - Math.cos(radians) * 110;
      const path = fill === 0 ? '' : fill === 1
        ? 'M160 50 A110 110 0 1 1 160 270 A110 110 0 1 1 160 50 Z'
        : 'M160 160 L160 50 A110 110 0 ' + (fill > 0.5 ? '1' : '0') + ' 1 ' + x + ' ' + y + ' Z';
      node.setAttribute('d', path);
    });
    dial.setAttribute('aria-valuenow', String(Math.round(value)));
    dial.setAttribute('aria-valuetext', Math.round(value) + ' ' + minutesInput.labels[0]?.textContent);
  }

  function renderTable(s) {
    const completed = new Set(s.plans.flatMap((day) => day.items.filter((item) => item.cardDone)
      .map((item) => item.taskId)));
    const signature = JSON.stringify([s.view, s.taskId, isActive(s), timer.disabled, query, [...completed]]);
    if (signature === tableSignature) return;
    tableSignature = signature;
    const rank = { urgent: 0, important: 1, low: 2, none: 3 };
    const sorted = [...rows].sort((a, b) => {
      const left = a.dataset, right = b.dataset;
      const order = s.view.sort === 'priority' ? (rank[left.priority] ?? 3) - (rank[right.priority] ?? 3)
        : collator.compare(left[s.view.sort] ?? '', right[s.view.sort] ?? '');
      return (order || collator.compare(left.title, right.title)) * (s.view.descending ? -1 : 1);
    });
    const body = one('tbody');
    if (sorted.some((row, index) => body.children[index] !== row)) body.append(...sorted);
    let visible = 0, hiddenCount = 0;
    const search = query.toLocaleLowerCase(root.dataset.lang);
    for (const row of rows) {
      const task = row.dataset;
      const closed = task.status === 'done' || completed.has(task.taskId);
      const hidden = s.view.hiddenTasks.includes(task.taskId) || s.view.hiddenProjects.includes(task.projectId);
      if (hidden && !closed) hiddenCount++;
      const matches = (!s.view.project || s.view.project === task.projectId)
        && (!s.view.status || s.view.status === task.status)
        && (!s.view.priority || s.view.priority === task.priority)
        && (!search || (task.title + ' ' + task.project).toLocaleLowerCase(root.dataset.lang).includes(search));
      row.hidden = closed || !matches || (hidden && !s.view.showHidden);
      if (!row.hidden) visible++;
      row.dataset.excluded = String(hidden);
      row.dataset.selected = String(task.taskId === s.taskId);
      const select = row.querySelector('[data-focus-select]');
      select.setAttribute('aria-pressed', String(task.taskId === s.taskId));
      select.disabled = isActive(s) || timer.disabled || closed;
    }
    one('[data-focus-empty]').hidden = visible !== 0;
    one('[data-focus-count]').textContent = texts.taskCount
      .replace('{n}', String(visible)).replace('{hidden}', String(hiddenCount));
    for (const control of all('[data-focus-filter]')) control.value = s.view[control.dataset.focusFilter];
    one('[data-focus-sort]').value = s.view.sort;
    one('[data-focus-show-hidden]').checked = s.view.showHidden;
    for (const box of all('[data-focus-project]')) {
      box.checked = !s.view.hiddenProjects.includes(box.dataset.focusProject);
    }
  }

  function render(s, status) {
    const active = isActive(s);
    const running = s.status === 'running';
    const planPanel = one('[data-focus-plan]');
    const taskPanel = one('[data-focus-tasks]');
    const focused = document.activeElement;
    const panelFocused = planPanel.contains(focused) || taskPanel.contains(focused);
    const startControl = one('[data-focus-start]');
    const pauseControl = one('[data-focus-pause]');
    const resumeControl = one('[data-focus-resume]');
    const skipControl = one('[data-focus-skip-break]');
    const panelsHidden = running || s.prefs.hideTasks;
    root.dataset.focusMotion = s.prefs.motion;
    art.dataset.dialColor = s.prefs.dialColor;
    art.dataset.handColor = s.prefs.handColor;
    panels(panelsHidden);
    setText(one('[data-focus-status]'), status.disabled ? texts.disabled : texts[s.status]);
    const warning = one('[data-focus-warning]');
    warning.hidden = status.storageAvailable && !status.disabled;
    setText(warning, status.disabled ? texts.disabled : texts.storageFailed);
    const left = remaining(s, Date.now());
    if (!dragging) {
      setText(clock, formatClock(left));
      paintDial(left / 60_000);
      if (document.activeElement !== minutesInput) showMinutes(duration(s) / 60_000);
    }
    const field = phaseField(s);
    minutesInput.max = String(LIMITS[field][1]);
    minutesInput.disabled = active || status.disabled;
    dial.setAttribute('aria-valuemax', minutesInput.max);
    dial.setAttribute('aria-disabled', String(active || status.disabled));
    setText(one('[data-focus-end]'), s.status === 'running'
      ? texts.finishAt.replace('{time}', timeFormat.format(s.endsAt)) : '');
    one('[data-focus-end]').hidden = s.status !== 'running';
    const startButton = one('[data-focus-start]');
    startButton.hidden = active;
    const planFinished = startsFocus(s) && dayItems(s, localDay()).some((item) => !item.unavailable)
      && !nextTask(s, localDay());
    startButton.disabled = status.disabled || planFinished;
    setText(startButton, planFinished ? texts.planFinished : s.status === 'complete'
      ? (s.phase === 'focus' ? texts.startBreak : texts.start)
      : (s.phase === 'focus' ? texts.start : texts.startBreak));
    one('[data-focus-pause]').hidden = s.status !== 'running';
    one('[data-focus-resume]').hidden = s.status !== 'paused';
    const awaitingBreak = s.phase === 'focus' && s.status === 'complete';
    const inBreak = s.phase !== 'focus' && s.status !== 'complete';
    skipControl.hidden = !awaitingBreak && !inBreak;
    skipControl.disabled = status.disabled;
    for (const button of all('[data-focus-phase]')) {
      button.setAttribute('aria-pressed', String(button.dataset.focusPhase === s.phase));
      button.disabled = active || status.disabled;
    }
    for (const button of all('[data-focus-preset]')) button.disabled = active || s.phase !== 'focus' || status.disabled;
    const task = tasks.get(s.taskId);
    for (const input of all('[data-focus-pref]')) {
      const key = input.dataset.focusPref;
      if (input.type === 'checkbox' && !pendingPrefs.has(key)) input.checked = s.prefs[key];
      else if (document.activeElement !== input) input.value = String(s.prefs[key]);
      input.disabled = status.disabled || (Object.hasOwn(LIMITS, key) && active) || (key === 'comment' && !task);
    }
    const permission = 'Notification' in window ? Notification.permission : 'unsupported';
    one('[data-focus-pref="notifications"]').disabled = status.disabled || permission === 'unsupported';
    setText(one('[data-focus-permission]'), texts['permission' + permission[0].toUpperCase() + permission.slice(1)]);
    const audio = status.audio || 'blocked';
    setText(one('[data-focus-sound-status]'), texts['sound' + audio[0].toUpperCase() + audio.slice(1)]);
    const soundWarning = one('[data-focus-sound-warning]');
    soundWarning.hidden = !s.prefs.sound || audio === 'ready' || status.disabled;
    setText(one('[data-focus-sound-warning-text]'), texts['sound' + audio[0].toUpperCase() + audio.slice(1)]);
    renderTable(s);
    planner.render(s);
    if (running && (panelFocused || focused === startControl || focused === resumeControl
      || focused === skipControl)) {
      pauseControl.focus({ preventScroll: true });
    } else if (s.status === 'paused' && focused === pauseControl) {
      resumeControl.focus({ preventScroll: true });
    } else if (!active && (focused === pauseControl || focused === resumeControl || focused === skipControl)) {
      (startControl.disabled ? one('[data-focus-phase="focus"]') : startControl).focus({ preventScroll: true });
    }
  }

  function commitMinutes(value) {
    const field = phaseField(timer.state);
    const [min, max] = LIMITS[field];
    if (!Number.isInteger(value) || value < min || value > max) return false;
    showMinutes(value);
    void timer.update((s) => isActive(s) ? s : updatePrefs(reset(s), { [phaseField(s)]: value }));
    return true;
  }

  const angleAt = (event) => {
    const rect = dial.getBoundingClientRect();
    return (Math.atan2(event.clientX - rect.left - rect.width / 2,
      -(event.clientY - rect.top - rect.height / 2)) * 180 / Math.PI + 360) % 360;
  };
  dial.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || isActive(timer.state) || timer.disabled) return;
    event.preventDefault();
    dial.focus({ preventScroll: true });
    const angle = angleAt(event);
    dragging = { angle, minutes: dialSelection(duration(timer.state) / 60_000, angle, Number(minutesInput.max)) };
    dial.dataset.dragging = '';
    dial.setPointerCapture(event.pointerId);
    paintDial(Math.max(1, dragging.minutes));
    const minutes = Math.max(1, Math.round(dragging.minutes));
    setText(clock, formatClock(minutes * 60_000));
    showMinutes(minutes);
  });
  dial.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const angle = angleAt(event);
    dragging.minutes = dialMinutes(dragging.minutes, angle, dragging.angle, Number(minutesInput.max), 0);
    dragging.angle = angle;
    paintDial(Math.max(1, dragging.minutes));
    const minutes = Math.max(1, Math.round(dragging.minutes));
    setText(clock, formatClock(minutes * 60_000));
    showMinutes(minutes);
  });
  dial.addEventListener('pointerup', () => {
    if (!dragging) return;
    const value = Math.max(1, Math.round(dragging.minutes));
    dragging = null;
    delete dial.dataset.dragging;
    commitMinutes(value);
  });
  dial.addEventListener('pointercancel', () => {
    dragging = null;
    delete dial.dataset.dragging;
    render(timer.state, { storageAvailable: true, disabled: timer.disabled });
  });
  dial.addEventListener('keydown', (event) => {
    if (isActive(timer.state) || timer.disabled) return;
    const current = duration(timer.state) / 60_000;
    const values = { ArrowUp: current + 1, ArrowRight: current + 1, ArrowDown: current - 1,
      ArrowLeft: current - 1, PageUp: current + 5, PageDown: current - 5, Home: 1, End: Number(minutesInput.max) };
    if (!Object.hasOwn(values, event.key)) return;
    event.preventDefault();
    commitMinutes(Math.max(1, Math.min(Number(minutesInput.max), values[event.key])));
  });
  minutesInput.addEventListener('change', () => {
    minutesInput.setCustomValidity('');
    if (!commitMinutes(Number(minutesInput.value))) {
      minutesInput.setCustomValidity(texts.invalid);
      minutesInput.reportValidity();
    }
  });
  one('[data-focus-start]').addEventListener('click', () => {
    if (!minutesInput.reportValidity()) return;
    if (timer.state.prefs.sound) timer.prepareAudio();
    void timer.update((s, now) => start(s, now, crypto.randomUUID()), { chooseTask: startsFocus });
  });
  one('[data-focus-pause]').addEventListener('click', () => timer.update(pause));
  one('[data-focus-resume]').addEventListener('click', () => {
    if (timer.state.prefs.sound) timer.prepareAudio();
    void timer.update(resume);
  });
  one('[data-focus-reset]').addEventListener('click', () => timer.update(reset));
  one('[data-focus-skip-break]').addEventListener('click', () => {
    if (timer.state.prefs.sound) timer.prepareAudio();
    void timer.update((s, now) => skipBreak(s, now, crypto.randomUUID()), { chooseTask: () => true });
  });
  for (const button of all('[data-focus-phase]')) button.addEventListener('click',
    () => timer.update((s) => setPhase(s, button.dataset.focusPhase)));
  for (const button of all('[data-focus-preset]')) button.addEventListener('click',
    () => commitMinutes(Number(button.dataset.focusPreset)));
  one('[data-focus-search]').addEventListener('input', (event) => {
    query = event.target.value;
    renderTable(timer.state);
  });
  for (const input of all('[data-focus-filter]')) input.addEventListener('change',
    () => view({ [input.dataset.focusFilter]: input.value }));
  one('[data-focus-sort]').addEventListener('change', (event) => view({ sort: event.target.value }));
  one('[data-focus-reverse]').addEventListener('click', () => view({ descending: !timer.state.view.descending }));
  one('[data-focus-show-hidden]').addEventListener('change', (event) => view({ showHidden: event.target.checked }));
  for (const box of all('[data-focus-project]')) box.addEventListener('change', () => {
    const ids = new Set(timer.state.view.hiddenProjects);
    if (box.checked) ids.delete(box.dataset.focusProject); else ids.add(box.dataset.focusProject);
    void view({ hiddenProjects: [...ids] });
  });
  for (const row of rows) {
    row.querySelector('[data-focus-select]').addEventListener('click',
      () => timer.update((s) => isActive(s) ? s
        : { ...s, explicitTask: s.taskId !== row.dataset.taskId,
          taskId: s.taskId === row.dataset.taskId ? null : row.dataset.taskId }));
  }
  one('[data-focus-clear-filters]').addEventListener('click', () => {
    query = '';
    one('[data-focus-search]').value = '';
    void view({ hiddenTasks: [], hiddenProjects: [], project: '', status: '', priority: '' });
  });
  settingsOpener.addEventListener('click', (event) => {
    event.preventDefault();
    dialog.showModal();
  });
  dialog.addEventListener('close', () => settingsOpener.focus({ preventScroll: true }));
  one('[data-focus-settings-close]').addEventListener('click', () => dialog.close());
  for (const input of all('[data-focus-pref]')) input.addEventListener('change', async () => {
    const key = input.dataset.focusPref;
    if (key === 'notifications' && input.checked) {
      if (!await timer.enableNotifications()) toast(texts.notificationFailed);
      return;
    }
    const value = input.type === 'checkbox' ? input.checked
      : input.type === 'number' || input.type === 'range' ? Number(input.value) : input.value;
    pendingPrefs.add(key);
    if (key === 'sound' && value) void timer.prepareAudio();
    input.setCustomValidity('');
    if (input.type === 'number' && !input.checkValidity()) {
      pendingPrefs.delete(key); input.reportValidity(); return;
    }
    try { await prefs({ [key]: value }); }
    finally {
      pendingPrefs.delete(key);
      if (input.type === 'checkbox') input.checked = timer.state.prefs[key];
    }
  });
  one('[data-focus-unlock-sound]').addEventListener('click', () => timer.testSound());
  one('[data-focus-test-sound]').addEventListener('click', () => timer.testSound());
  one('[data-focus-test-notification]').addEventListener('click', timer.testNotification);
  timer.subscribe(render);
  void timer.update((s) => reconcileTasks(s, tasks));
}
