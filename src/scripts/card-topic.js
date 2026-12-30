// Safari can show hidden options. Keep the other projects' groups outside the select.
export function syncTopics(form) {
  const topic = form.querySelector('select[name="topic"]');
  if (!topic) return;
  const project = form.querySelector('select[name="project"]');
  const groups = [...topic.querySelectorAll('[data-project]')];
  const choices = new Map();
  const selected = topic.selectedOptions[0]?.closest('[data-project]');
  if (selected) choices.set(selected.dataset.project, topic.value);
  const show = () => {
    for (const group of groups) {
      if (group.dataset.project === project.value) topic.append(group);
      else group.remove();
    }
    topic.value = choices.get(project.value) ?? '';
    topic.closest('label').classList.toggle('hidden', topic.options.length === 1);
  };
  topic.addEventListener('change', () => choices.set(project.value, topic.value));
  project.addEventListener('change', show);
  show();
}
