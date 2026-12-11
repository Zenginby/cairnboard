// The Pomodoro timer button and panel (Settings > Extensions). The countdown lives in pomodoro-state.js and in
// localStorage as an end time, so a reload, a sleeping computer or another tab never changes it.
import {
  STORAGE_KEY, PRESETS, LIMITS, advance, formatClock, markHandled, parseState, pause, remainingMs, reset, resume,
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

  // The stored state is the truth; this tab keeps a copy for drawing and, if the browser refuses storage, as the only
  // copy, so the timer still runs and finishes.
  let memory = parseState(null);
  function readStored() {
    let raw;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch { return memory; }
    memory = parseState(raw);
    return memory;
  }
  function writeStored(next) {
    memory = next;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* The copy above carries the timer. */ }
  }
  let state = readStored();
  // The Own choice is a screen choice; a stored length that matches no preset shows as Own on its own.
  let ownChosen = false;
  let ownError = false;

  // Every change and every phase end runs under one lock: read what is stored now, apply, write. A tab that has not
  // yet heard about another tab's change therefore never writes its old copy back. Without locks it runs at once.
  function locked(run) {
    if (navigator.locks?.request) return navigator.locks.request('cairn-pomodoro', run);
    run();
    return Promise.resolve();
  }

  // A phase whose end has passed becomes "done" exactly once: the tab that finds it unhandled owns the alerts.
  function settle(current) {
    const { state: next, ended } = advance(current, Date.now());
    if (!ended) return { state: current, ended: null };
    if (current.handled === ended.id) return { state: next, ended: null };
    return { state: markHandled(next, ended.id), ended };
  }

  /** @param {((s: object, now: number) => object | null) | null} [change] */
  function edit(change = null) {
    return locked(() => {
      const fresh = readStored();
      const settled = settle(fresh);
      const changed = change ? change(settled.state, Date.now()) : null;
      const next = changed ?? settled.state;
      if (next !== fresh) writeStored(next);
      state = next;
      render();
      if (settled.ended) announce(settled.ended);
    });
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

  let audio = null;
  // Browsers only let a page make sound after the owner has touched it, so the context is made (and woken) in the
  // click that turns sound on or starts a timer, and reused when a phase ends.
  function prepareAudio() {
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return null;
      audio ??= new Context();
      if (audio.state === 'suspended') audio.resume().catch(() => {});
    } catch { audio = null; }
    return audio;
  }

  function tone() {
    try {
      const context = audio ?? prepareAudio();
      if (!context) return;
      const play = () => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = 880;
        gain.gain.setValueAtTime(0.2, context.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.6);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start();
        oscillator.stop(context.currentTime + 0.6);
      };
      if (context.state === 'running') play(); else context.resume().then(play, () => {});
    } catch { /* A blocked or missing audio device only means no sound. */ }
  }

  // The alerts of one finished phase; only the tab that handled it gets here. The others see the change through the
  // storage event.
  function announce(ended) {
    toast(ended.phase === 'focus' ? texts.focusDoneToast : texts.breakDone);
    if (state.sound) tone();
  }

  // Reads what is stored, so a copy gone stale in a background tab is replaced before anything is drawn.
  function tick() {
    state = readStored();
    if (advance(state, Date.now()).ended) edit(); else render();
  }

  function commitLengths() {
    const focus = Number(focusInput.value);
    const rest = Number(breakInput.value);
    const within = (value, [min, max]) => Number.isInteger(value) && value >= min && value <= max;
    const blank = focusInput.value.trim() === '' || breakInput.value.trim() === '';
    ownError = blank || !within(focus, LIMITS.focus) || !within(rest, LIMITS.break);
    if (ownError) render(); else edit((s) => setLengths(s, focus, rest));
  }

  const setOpen = (open) => edit((s) => ({ ...s, open }));
  toggle.addEventListener('click', () => edit((s) => ({ ...s, open: !s.open })));
  root.querySelector('[data-pomodoro-minimize]').addEventListener('click', () => {
    toggle.focus();
    setOpen(false);
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    toggle.focus();
    setOpen(false);
  });
  startButton.addEventListener('click', () => { prepareAudio(); edit((s, now) => start(s, now)); });
  pauseButton.addEventListener('click', () => edit((s, now) => pause(s, now)));
  resumeButton.addEventListener('click', () => { prepareAudio(); edit((s, now) => resume(s, now)); });
  resetButton.addEventListener('click', () => { ownError = false; edit((s) => reset(s)); });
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
      edit((s) => setLengths(s, focus, rest));
    });
  }
  for (const input of [focusInput, breakInput]) input.addEventListener('input', commitLengths);
  soundBox.addEventListener('change', () => {
    if (soundBox.checked) prepareAudio();
    edit((s) => ({ ...s, sound: soundBox.checked }));
  });

  addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    state = readStored();
    render();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  addEventListener('pageshow', tick);
  setInterval(tick, 1000);
  tick();
}
