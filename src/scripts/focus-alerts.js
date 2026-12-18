import { PHASES } from './focus-state.js';
import { toast } from './toast.js';

// Audio stays in the page and is unlocked by a real interaction, including after a reload or navigation.
// Completion messages contain no task text; another ready tab can ring when the completing tab is suspended.
export function createAlerts({ key, texts, state, changed, active }) {
  let audio = null;
  let channel = null;
  const seen = new Set();
  // Update audio feedback after the current click, so a disappearing hint cannot move the pressed control.
  const refresh = () => { setTimeout(changed, 0); };
  const audioStatus = () => {
    if (!active() || !state().prefs.sound) return 'off';
    if (state().prefs.volume === 0) return 'muted';
    if (!(window.AudioContext || window.webkitAudioContext)) return 'unsupported';
    return audio?.state === 'running' ? 'ready' : 'blocked';
  };

  function prepare() {
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return Promise.resolve(false);
      if (!audio || audio.state === 'closed') {
        audio = new Context();
        audio.onstatechange = refresh;
      }
      const pending = audio.state === 'running' ? Promise.resolve() : audio.resume();
      // A blocked resume may never resolve. Do not hang the UI while waiting for autoplay permission.
      return new Promise((resolve) => {
        const timeout = setTimeout(() => { refresh(); resolve(false); }, 2000);
        Promise.resolve(pending).then(() => {
          clearTimeout(timeout); refresh(); resolve(audio.state === 'running');
        }, () => { clearTimeout(timeout); refresh(); resolve(false); });
      });
    } catch { refresh(); return Promise.resolve(false); }
  }

  function bell() {
    if (audio?.state !== 'running' || state().prefs.volume === 0) return false;
    try {
      for (const offset of [0, 0.6, 1.2]) {
        const at = audio.currentTime + offset;
        for (const [frequency, strength] of [[880, 0.45], [1320, 0.12]]) {
          const oscillator = audio.createOscillator();
          const gain = audio.createGain();
          oscillator.frequency.value = frequency;
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(state().prefs.volume * strength, at + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.55);
          oscillator.connect(gain).connect(audio.destination);
          oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
          oscillator.start(at);
          oscillator.stop(at + 0.56);
        }
      }
      return true;
    } catch { return false; }
  }

  async function ringOnce(event) {
    if (!active() || !state().prefs.sound || audioStatus() !== 'ready' || seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > 100) seen.delete(seen.values().next().value);
    const run = () => {
      let played = false;
      try {
        if (localStorage.getItem(key + ':rang') === event.id) return;
        played = bell();
        if (played) localStorage.setItem(key + ':rang', event.id);
      } catch { if (!played) bell(); }
    };
    if (navigator.locks?.request) await navigator.locks.request(key + ':bell', run);
    else run();
  }

  try {
    channel = new BroadcastChannel(key + ':alerts');
    channel.onmessage = ({ data }) => {
      if (!data || typeof data.id !== 'string' || data.id.length > 80 || !PHASES.includes(data.phase)
        || !Number.isFinite(data.at) || Math.abs(Date.now() - data.at) > 30_000) return;
      void ringOnce(data);
    };
  } catch { /* A single tab can still ring without BroadcastChannel. */ }
  const unlock = (event) => { if (event.isTrusted && active() && state().prefs.sound) void prepare(); };
  document.addEventListener('click', unlock, { capture: true });
  document.addEventListener('keydown', unlock, { capture: true });

  return {
    status: audioStatus,
    prepare,
    ring(event) {
      const message = { id: event.id, phase: event.phase, at: Date.now() };
      channel?.postMessage(message);
      void ringOnce(message);
      if (state().prefs.sound && audioStatus() !== 'ready') changed();
    },
    async testSound() {
      const ready = await prepare();
      const played = ready && bell();
      toast(played ? texts.soundTested : state().prefs.volume === 0 ? texts.soundMuted : texts.soundBlocked);
      return played;
    },
  };
}
