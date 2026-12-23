import { chooseTask, dayItems, localDay, markCardDone, MAX_TARGET, moveInDay, pendingTask, planTask,
  setTarget, unplanTask } from './focus-plan.js';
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
  let openId = null;
  const date = () => localDay();
  const items = () => dayItems(timer.state, date());
  const update = (change) => timer.update(change);
  const announce = (text, id) => { announcement.textContent = text.replace('{task}', tasks.get(id)?.title ?? id); };

  function render(s) {
    // A row removed elsewhere does not come back open when its task is added again.
    if (openId && !dayItems(s, date()).some((item) => item.taskId === openId)) openId = null;
    const next = JSON.stringify([date(), s.plans, s.taskId, active(s), timer.disabled,
      s.prefs.focusMinutes, [...busy], openId]);
    if (signature === next) return;
    signature = next;
    const plan = dayItems(s, date());
    root.querySelector('[data-focus-plan-empty]').hidden = plan.length !== 0;
    root.querySelector('[data-focus-plan-hint]').hidden = active(s) || !plan.some(pendingTask)
      || plan.some((item) => item.taskId === s.taskId);
    root.querySelector('[data-focus-plan-summary]').textContent = plan.length === 0 ? '' : texts.planSummary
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
        node.querySelector('[data-plan-name]').textContent = title;
        const options = node.querySelector('[data-plan-options]');
        options.id = 'focus-plan-options-' + item.taskId;
        options.setAttribute('aria-label', title);
        node.querySelector('[data-plan-select]').setAttribute('aria-controls', options.id);
        for (const button of options.querySelectorAll('button')) {
          button.setAttribute('aria-label', (button.getAttribute('aria-label') || button.textContent)
            + ': ' + title);
        }
        nodes.set(item.taskId, node);
      }
      node.dataset.selected = String(s.taskId === item.taskId);
      node.dataset.finished = String(item.done >= item.target);
      node.dataset.cardDone = String(Boolean(item.cardDone));
      const open = openId === item.taskId;
      node.querySelector('[data-plan-select]').setAttribute('aria-expanded', String(open));
      node.querySelector('[data-plan-options]').hidden = !open;
      const count = texts.planProgress.replace('{done}', String(item.done)).replace('{target}', String(item.target));
      const part = (text, name) => {
        const span = document.createElement('span');
        span.textContent = text;
        if (name) {
          span.className = 'focus-plan-' + name;
          span.setAttribute('data-plan-' + name, '');
        }
        return span;
      };
      const state = unavailable ? texts.unavailable : item.cardDone ? texts.cardCompleted
        : item.done >= item.target ? texts.targetReached : '';
      const parts = [s.taskId === item.taskId && part(texts.onTimer, 'current'), state && part(state, 'status'),
        part(count), task?.project && part(task.project)].filter(Boolean);
      node.querySelector('[data-plan-meta]').replaceChildren(
        ...parts.flatMap((span, at) => at ? [' · ', span] : [span]));
      const closed = unavailable || Boolean(item.cardDone);
      node.querySelector('[data-plan-goal]').hidden = closed;
      node.querySelector('[data-plan-target]').textContent = String(item.target);
      node.querySelector('[data-plan-less]').disabled = timer.disabled || item.target <= 1;
      node.querySelector('[data-plan-more]').disabled = timer.disabled || item.target >= MAX_TARGET;
      const complete = node.querySelector('[data-plan-complete]');
      complete.hidden = closed;
      complete.disabled = timer.disabled || busy.has(item.taskId);
      node.querySelector('[data-plan-up]').disabled = timer.disabled || index === 0;
      node.querySelector('[data-plan-remove]').disabled = timer.disabled;
    });
    const ordered = plan.map((item) => nodes.get(item.taskId));
    // Do not detach focused inputs on the per-second timer tick.
    if (ordered.some((node, index) => list.children[index] !== node)) list.append(...ordered);
    const selected = new Set(plan.map((item) => item.taskId));
    for (const button of root.querySelectorAll('[data-focus-add-today]')) {
      const task = tasks.get(button.dataset.focusAddToday);
      const planned = selected.has(task.taskId);
      button.dataset.planned = String(planned);
      button.disabled = timer.disabled || task.status === 'done' || (!planned && plan.length >= 100);
      button.querySelector('[data-today-tick]').hidden = !planned;
      button.querySelector('[data-today-text]').textContent = planned ? texts.today : texts.addToday;
      button.setAttribute('aria-label', (planned ? texts.todayRemove : texts.addToday) + ': ' + task.title);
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

  for (const button of root.querySelectorAll('[data-focus-add-today]')) button.addEventListener('click', () => {
    const id = button.dataset.focusAddToday;
    const planned = button.dataset.planned === 'true';
    void update((s) => (planned ? unplanTask : planTask)(s, date(), id, active(s)))
      .then(() => announce(planned ? texts.planRemoved : texts.planAdded, id));
  });
  list.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    const id = button?.closest('[data-plan-id]')?.dataset.planId;
    if (!id || button.disabled) return;
    if (button.hasAttribute('data-plan-complete')) void completeCard(id);
    if (button.hasAttribute('data-plan-select')) {
      // Opening a row also puts its task on the timer; closing it only closes it.
      openId = openId === id ? null : id;
      render(timer.state);
      if (openId && tasks.has(id)) void update((s) => chooseTask(s, date(), id, active(s)));
    }
    const step = button.hasAttribute('data-plan-more') ? 1 : button.hasAttribute('data-plan-less') ? -1 : 0;
    if (step) void update((s) => {
      const item = dayItems(s, date()).find((entry) => entry.taskId === id);
      return item ? setTarget(s, date(), id, item.target + step) : s;
    }).then(() => {
      const target = items().find((entry) => entry.taskId === id)?.target;
      if (target) announce(texts.planTargetSet.replace('{n}', String(target)), id);
      // At a limit the pressed button is disabled; continue on the other one.
      if (button.disabled) nodes.get(id)?.querySelector(step > 0 ? '[data-plan-less]' : '[data-plan-more]').focus();
    });
    if (button.hasAttribute('data-plan-remove')) {
      const next = button.closest('li').nextElementSibling ?? button.closest('li').previousElementSibling;
      openId = null;
      void update((s) => unplanTask(s, date(), id, active(s))).then(() => {
        (next?.querySelector('[data-plan-select]') ?? root.querySelector('[data-focus-search]')).focus();
        announce(texts.planRemoved, id);
      });
    }
    if (button.hasAttribute('data-plan-up')) {
      const plan = items();
      const anchor = plan[plan.findIndex((item) => item.taskId === id) - 1];
      if (anchor) void update((s) => moveInDay(s, date(), id, anchor.taskId)).then(() => {
        const node = nodes.get(id);
        (node?.querySelector('[data-plan-up]:not(:disabled)') ?? node?.querySelector('[data-plan-select]'))
          ?.focus({ preventScroll: true });
        announce(texts.planMoved, id);
      });
    }
  });

  return { render };
}
