import { addToDay, dayItems, localDay, markCardDone, moveInDay, pendingTask,
  removeFromDay, setTarget } from './focus-plan.js';
import { reset } from './focus-state.js';
import { ask } from './confirm-dialog.js';
import { toast } from './toast.js';

export function createPlanner({ root, timer, tasks, texts, active, changed }) {
  const list = root.querySelector('[data-focus-plan-list]');
  const template = root.querySelector('[data-focus-plan-template]');
  const announcement = root.querySelector('[data-focus-plan-announcement]');
  const nodes = new Map();
  const busy = new Set();
  let signature = '';
  const date = () => localDay();
  const items = () => dayItems(timer.state, date());
  const update = (change) => timer.update(change);
  const announce = (text, id) => { announcement.textContent = text.replace('{task}', tasks.get(id)?.title ?? id); };

  function render(s) {
    const next = JSON.stringify([date(), s.plans, s.taskId, active(s), timer.disabled,
      s.prefs.focusMinutes, [...busy]]);
    if (signature === next) return;
    signature = next;
    const plan = dayItems(s, date());
    root.querySelector('[data-focus-plan-empty]').hidden = plan.length !== 0;
    root.querySelector('[data-focus-plan-summary]').textContent = texts.planSummary
      .replace('{done}', String(plan.reduce((n, item) => n + item.done, 0)))
      .replace('{target}', String(plan.reduce((n, item) => n + item.target, 0)))
      .replace('{minutes}', String(plan.reduce((n, item) => n + item.target, 0) * s.prefs.focusMinutes));
    for (const [id, node] of nodes) if (!plan.some((item) => item.taskId === id)) { node.remove(); nodes.delete(id); }
    plan.forEach((item, index) => {
      const task = tasks.get(item.taskId);
      const title = task?.title ?? item.taskId;
      const unavailable = !task || item.unavailable;
      let node = nodes.get(item.taskId);
      if (!node) {
        node = template.content.firstElementChild.cloneNode(true);
        node.dataset.planId = item.taskId;
        node.querySelector('[data-plan-select]').textContent = title;
        node.querySelector('[data-plan-project]').textContent = task?.project ?? '';
        for (const button of node.querySelectorAll('button')) {
          button.setAttribute('aria-label', (button.getAttribute('aria-label') || button.textContent)
            + ': ' + title);
        }
        node.querySelector('[data-plan-target]').setAttribute('aria-label',
          texts.planTarget + ': ' + title);
        nodes.set(item.taskId, node);
      }
      node.dataset.selected = String(s.taskId === item.taskId);
      node.dataset.finished = String(item.done >= item.target);
      node.dataset.cardDone = String(Boolean(item.cardDone));
      const select = node.querySelector('[data-plan-select]');
      select.disabled = active(s) || timer.disabled || unavailable || item.cardDone;
      select.setAttribute('aria-pressed', String(s.taskId === item.taskId));
      const input = node.querySelector('[data-plan-target]');
      if (document.activeElement !== input) input.value = String(item.target);
      input.disabled = timer.disabled || unavailable || item.cardDone;
      const status = node.querySelector('[data-plan-status]');
      status.hidden = !unavailable && !item.cardDone && item.done < item.target;
      status.textContent = unavailable ? texts.unavailable : item.cardDone ? texts.cardCompleted : texts.targetReached;
      const complete = node.querySelector('[data-plan-complete]');
      complete.hidden = unavailable || Boolean(item.cardDone);
      complete.disabled = timer.disabled || busy.has(item.taskId);
      node.querySelector('[data-plan-progress]').textContent = texts.planProgress
        .replace('{done}', String(item.done)).replace('{target}', String(item.target));
      node.querySelector('[data-plan-up]').disabled = timer.disabled || index === 0;
      node.querySelector('[data-plan-remove]').disabled = timer.disabled;
    });
    const ordered = plan.map((item) => nodes.get(item.taskId));
    // Do not detach focused inputs on the per-second timer tick.
    if (ordered.some((node, index) => list.children[index] !== node)) list.append(...ordered);
    const selected = new Set(plan.map((item) => item.taskId));
    for (const box of root.querySelectorAll('[data-focus-add-today]')) {
      box.checked = selected.has(box.dataset.focusAddToday);
      box.disabled = timer.disabled || tasks.get(box.dataset.focusAddToday).status === 'done'
        || (!box.checked && plan.length >= 100);
      box.setAttribute('aria-label', (box.checked ? texts.removeToday : texts.addToday)
        + ': ' + tasks.get(box.dataset.focusAddToday).title);
    }
  }

  async function completeCard(id) {
    if (busy.has(id)) return;
    busy.add(id);
    render(timer.state);
    let confirmed = false;
    try {
      const interrupted = active(timer.state) && timer.state.phase === 'focus' && timer.state.taskId === id;
      const question = texts.confirmComplete.replace('{task}', () => tasks.get(id).title)
        + (interrupted ? ' ' + texts.confirmActiveComplete : '');
      confirmed = await ask(question, { confirmLabel: texts.completeCard, danger: false });
      if (!confirmed) return;
      if (timer.disabled) throw new Error('Timer disabled.');
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const options = { credentials: 'same-origin', referrerPolicy: 'same-origin', signal: controller.signal };
        const page = await fetch('/pomodoro', options);
        const doc = new DOMParser().parseFromString(await page.text(), 'text/html');
        if (!page.ok || doc.querySelector('[data-focus-workspace]')?.dataset.scope !== root.dataset.scope) {
          throw new Error('Data folder changed.');
        }
        const csrf = doc.querySelector('[data-focus-runtime]')?.dataset.csrf;
        if (!csrf) throw new Error('No card form.');
        const response = await fetch('/cards/' + encodeURIComponent(id) + '/complete', { ...options,
          method: 'POST', body: new URLSearchParams({ csrf, scope: root.dataset.scope }) });
        const target = new URL(response.url);
        if (!response.ok || !response.redirected || target.origin !== location.origin
          || target.pathname !== '/cards/' + id) throw new Error('Completion not confirmed.');
      } finally { clearTimeout(timeout); }
      tasks.get(id).status = 'done';
      changed();
      await update((s) => {
        const next = markCardDone(s, id);
        return active(s) && s.phase === 'focus' && s.taskId === id ? { ...reset(next), taskId: null } : next;
      });
      toast(texts.cardCompleted);
    } catch { toast(texts.cardCompleteFailed); } // A failed or ambiguous write is never retried automatically.
    finally {
      busy.delete(id);
      render(timer.state);
      if (active(timer.state)) {
        root.querySelector(timer.state.status === 'running' ? '[data-focus-pause]' : '[data-focus-resume]')
          .focus({ preventScroll: true });
      } else {
        const next = items().find(pendingTask);
        const target = confirmed && next ? nodes.get(next.taskId)?.querySelector('[data-plan-select]')
          : nodes.get(id)?.querySelector('[data-plan-complete]:not([hidden])');
        (target ?? root.querySelector('[data-focus-search]')).focus({ preventScroll: true });
      }
    }
  }

  for (const box of root.querySelectorAll('[data-focus-add-today]')) box.addEventListener('change', () => {
    const id = box.dataset.focusAddToday;
    const checked = box.checked;
    void update((s) => checked ? addToDay(s, date(), id) : removeFromDay(s, date(), id));
  });
  list.addEventListener('change', (event) => {
    const input = event.target.closest('[data-plan-target]');
    if (!input) return;
    if (!input.reportValidity()) return;
    void update((s) => setTarget(s, date(), input.closest('[data-plan-id]').dataset.planId, Number(input.value)));
  });
  list.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    const id = button?.closest('[data-plan-id]')?.dataset.planId;
    if (!id || button.disabled) return;
    if (button.hasAttribute('data-plan-complete')) void completeCard(id);
    if (button.hasAttribute('data-plan-select')) void update((s) => active(s) ? s
      : { ...s, explicitTask: false, taskId: s.taskId === id ? null : id });
    if (button.hasAttribute('data-plan-remove')) {
      const next = button.closest('li').nextElementSibling ?? button.closest('li').previousElementSibling;
      void update((s) => removeFromDay(s, date(), id)).then(() => {
        (next?.querySelector('[data-plan-select]') ?? root.querySelector('[data-focus-search]')).focus();
        announce(texts.planRemoved, id);
      });
    }
    if (button.hasAttribute('data-plan-up')) {
      const plan = items();
      const anchor = plan[plan.findIndex((item) => item.taskId === id) - 1];
      if (anchor) void update((s) => moveInDay(s, date(), id, anchor.taskId)).then(() => {
        nodes.get(id)?.querySelector('[data-plan-select]').focus({ preventScroll: true });
        announce(texts.planMoved, id);
      });
    }
  });

  return { render };
}
