// The Pomodoro timer button and panel (Settings > Extensions). The countdown lives in pomodoro-state.js and in
// localStorage as an end time, so a reload, a sleeping computer or another tab never changes it.
import {
  STORAGE_KEY, PRESETS, advance, formatClock, markHandled, parseState, pause, remainingMs, reset, resume,
  setLengths, start,
} from './pomodoro-state.js';
import { toast } from './toast.js';

const root = document.querySelector('[data-pomodoro]');

if (root) {
  const texts = root.dataset;
  const toggle = root.querySelector('[data-pomodoro-toggle]');
  const panel = root.querySelector('[data-pomodoro-panel]');
  const label = root.querySelector('[data-pomodoro-label]');
  const pauseMark = root.querySelector('[data-pomodoro-pause-mark]');
  const phaseText = root.querySelector('[data-pomodoro-phase]');
  const clockText = root.querySelector('[data-pomodoro-clock]');
  const startButton = root.querySelector('[data-pomodoro-start]');
  const pauseButton = root.querySelector('[data-pomodoro-pause]');
  const resumeButton = root.querySelector('[data-pomodoro-resume]');
  const resetButton = root.querySelector('[data-pomodoro-reset]');
  const lengthRadios = [...root.querySelectorAll('[data-pomodoro-length]')];
  const focusInput = root.querySelector('[data-pomodoro-focus-min]');
  const breakInput = root.querySelector('[data-pomodoro-break-min]');
  const invalid = root.querySelector('[data-pomodoro-invalid]');
  const soundBox = root.querySelector('[data-pomodoro-sound]');
  const clockFormat = new Intl.DateTimeFormat(texts.lang || undefined, { hour: '2-digit', minute: '2-digit' });

  const load = () => {
    try { return parseState(localStorage.getItem(STORAGE_KEY)); } catch { return parseState(null); }
  };
  let state = load();
  // The Own choice is a screen choice; a stored length that matches no preset shows as Own on its own.
  let ownChosen = false;
  let ownError = false;

  function save(next) {
    state = next;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* The timer still runs in this tab. */ }
    render();
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function setAttribute(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  const phaseName = (phase) => ({
    focus: texts.focus, break: texts.break, focusDone: texts.focusDone, breakDone: texts.breakDone, idle: texts.focus,
  })[phase];

  function render() {
    const now = Date.now();
    const { phase } = state;
    const running = state.endsAt !== null;
    const paused = state.remainingMs !== null;
    const done = phase === 'focusDone' || phase === 'breakDone';
    const idle = phase === 'idle';
    const left = remainingMs(state, now);
    const clock = formatClock(left);
    const shown = idle ? clockFormat.format(now) : done ? phaseName(phase) : `${phaseName(phase)} ${clock}`;
    const minutes = String(Math.max(1, Math.floor(left / 60_000)));
    const parts = [texts.name];
    if (idle) parts.push(clockFormat.format(now));
    else if (done) parts.push(phaseName(phase).toLocaleLowerCase(texts.lang || undefined));
    else {
      parts.push(phaseName(phase).toLocaleLowerCase(texts.lang || undefined),
        texts.minutesLeft.replace('{n}', minutes));
      if (paused) parts.push(texts.paused);
    }
    setText(label, shown);
    setAttribute(toggle, 'aria-label', parts.join(', '));
    setAttribute(toggle, 'data-state', done ? 'done' : running ? 'running' : paused ? 'paused' : 'idle');
    pauseMark.toggleAttribute('hidden', !paused);
    setAttribute(toggle, 'aria-expanded', String(state.open));
    setText(phaseText, `${phaseName(phase)}${paused ? ` · ${texts.paused}` : ''}`);
    setText(clockText, done ? '00:00' : clock);

    const active = running || paused;
    startButton.hidden = active;
    pauseButton.hidden = !running;
    resumeButton.hidden = !paused;
    resetButton.hidden = idle;
    setText(startButton, phase === 'focusDone' ? texts.startBreak : texts.start);
    startButton.disabled = ownError;
    syncLengths(active);
    if (soundBox.checked !== state.sound) soundBox.checked = state.sound;
    syncPanel();
  }

  function syncLengths(active) {
    const preset = PRESETS.findIndex(([focus, rest]) => focus === state.focusMin && rest === state.breakMin);
    const own = ownChosen || preset === -1;
    for (const radio of lengthRadios) {
      const checked = radio.dataset.pomodoroLength === 'own' ? own : !own && radio.dataset.pomodoroLength
        === PRESETS[preset].join('-');
      if (radio.checked !== checked) radio.checked = checked;
      radio.disabled = active;
    }
    focusInput.disabled = active || !own;
    breakInput.disabled = active || !own;
    // Never overwrite what is being typed.
    if (document.activeElement !== focusInput && !ownError) focusInput.value = String(state.focusMin);
    if (document.activeElement !== breakInput && !ownError) breakInput.value = String(state.breakMin);
    for (const input of [focusInput, breakInput]) {
      if (ownError && own) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    }
    invalid.hidden = !(ownError && own);
  }

  let shownOpen = null;
  function syncPanel() {
    if (shownOpen === state.open) return;
    const first = shownOpen === null;
    shownOpen = state.open;
    // The page loads with the stored choice already in place, not animated into it.
    if (first) panel.dataset.instant = '';
    panel.dataset.open = String(state.open);
    panel.inert = !state.open;
    if (first) { void panel.offsetWidth; delete panel.dataset.instant; }
  }

  function setOpen(open, { focus = false } = {}) {
    if (state.open === open) return;
    save({ ...state, open });
    if (focus) toggle.focus();
  }

  function tone() {
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      const context = new Audio();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.2, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.6);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.6);
      oscillator.onended = () => context.close();
    } catch { /* A blocked or missing audio device only means no sound. */ }
  }

  // One tab moves the timer to "done" and tells the owner; the others see it through the storage event.
  function announce(ended) {
    const text = ended.phase === 'focus' ? texts.focusDoneToast : texts.breakDone;
    toast(text);
    if (state.sound) tone();
  }

  function handleEnd() {
    const now = Date.now();
    const { ended } = advance(state, now);
    if (!ended) return;
    const apply = () => {
      state = load();
      const result = advance(state, Date.now());
      if (!result.ended) { render(); return; }
      if (state.handled === result.ended.id) { save({ ...result.state }); return; }
      save(markHandled(result.state, result.ended.id));
      announce(result.ended);
    };
    if (navigator.locks?.request) navigator.locks.request('cairn-pomodoro', apply);
    else apply();
  }

  function tick() {
    handleEnd();
    render();
  }

  function commitLengths() {
    const focus = Number(focusInput.value);
    const rest = Number(breakInput.value);
    const blank = focusInput.value.trim() === '' || breakInput.value.trim() === '';
    const next = blank ? null : setLengths(state, focus, rest);
    ownError = next === null;
    if (next) save(next); else render();
  }

  toggle.addEventListener('click', () => setOpen(!state.open));
  root.querySelector('[data-pomodoro-minimize]').addEventListener('click', () => setOpen(false, { focus: true }));
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    setOpen(false, { focus: true });
  });
  startButton.addEventListener('click', () => save(start(state, Date.now())));
  pauseButton.addEventListener('click', () => save(pause(state, Date.now())));
  resumeButton.addEventListener('click', () => save(resume(state, Date.now())));
  resetButton.addEventListener('click', () => { ownError = false; save(reset(state)); });
  for (const radio of lengthRadios) {
    radio.addEventListener('change', () => {
      ownError = false;
      if (radio.dataset.pomodoroLength === 'own') {
        ownChosen = true;
        focusInput.disabled = false;
        breakInput.disabled = false;
        commitLengths();
        focusInput.focus();
        return;
      }
      ownChosen = false;
      const [focus, rest] = radio.dataset.pomodoroLength.split('-').map(Number);
      const next = setLengths(state, focus, rest);
      if (next) save(next);
    });
  }
  for (const input of [focusInput, breakInput]) input.addEventListener('input', commitLengths);
  soundBox.addEventListener('change', () => save({ ...state, sound: soundBox.checked }));

  addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    state = load();
    render();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  addEventListener('pageshow', tick);
  setInterval(tick, 1000);
  tick();
}
