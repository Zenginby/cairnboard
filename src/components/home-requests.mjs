// The waiting reader already sorts by priority and recency. Within a priority, give a new project a tile first.
export function splitRequests(items, { tiles = 3, queue = 4 } = {}) {
  const remaining = [...items];
  const selected = [], projects = new Set();
  const projectKey = (item) => item.projectInfo?.id ?? item.projectInfo?.ref ?? item.project ?? null;
  while (selected.length < tiles && remaining.length) {
    const priority = remaining[0].priority;
    const index = remaining.findIndex((item) => item.priority === priority && !projects.has(projectKey(item)));
    const [item] = remaining.splice(Math.max(0, index), 1);
    selected.push(item);
    projects.add(projectKey(item));
  }
  return { tiles: selected, queue: remaining.slice(0, queue), more: Math.max(0, remaining.length - queue) };
}

// Assign keys before splitting so an item has the same key in either part of the section.
export function requestKeys(items) {
  const counts = new Map();
  for (const { id } of items) {
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return new Map(items.map((item) => [item, counts.get(item.id) === 1 ? item.id : item.ref]));
}
