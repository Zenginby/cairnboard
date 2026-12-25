// Home bento packing: which boxes render decides where CSS auto-placement leaves holes in the grid, so the page
// computes each box's span here and widens the last box of a row into the hole on its right. Pure and DOM-free.

export const COLUMNS = 6;
export const MID_COLUMNS = 2;

// Follows CSS grid auto-placement for one-row boxes and returns each box's row and column.
export function place(spans, columns = COLUMNS) {
  let row = 0, col = 0;
  return spans.map((span) => {
    const width = Math.min(span, columns);
    if (col + width > columns) { row += 1; col = 0; }
    const at = { row, col, span: width };
    col += width;
    return at;
  });
}

// Widens the last box of every row to the grid's edge. Returns the spans in item order.
export function pack(spans, columns = COLUMNS) {
  const cells = place(spans, columns);
  return cells.map(({ row, col, span }, i) => (cells[i + 1]?.row === row ? span : columns - col));
}

// The closing row by number of boxes: four boxes make two even rows instead of three and a lone wide one.
const CLOSING_SPANS = { 1: 6, 2: 3, 3: 2, 4: 3 };

// The Home boxes in page order, with the span each has in app.css on wide (`span`) and medium (`mid`) screens.
// Keep in step with src/pages/index.astro and the render conditions of the box components.
export function homeSlots({ calendar, peeks, projects, research, pinned, recent }) {
  const slots = [{ id: 'hero', span: 4, mid: 2 }];
  if (calendar) slots.push({ id: 'calendar', span: 2, mid: 2 });
  if (peeks) slots.push({ id: 'peeks', span: 6, mid: 2 });
  projects.forEach((project, i) => slots.push({ id: `project-${i}`, span: project.featured ? 4 : 2,
    mid: project.featured ? 2 : 1 }));
  if (!projects.length) slots.push({ id: 'projects-empty', span: 6, mid: 2 });
  slots.push({ id: 'ongoing', span: 4, mid: 2 }, { id: 'side', span: 2, mid: 2 });
  const closing = ['latest-day', research && 'research', pinned && 'pinned', recent && 'recent'].filter(Boolean);
  return [...slots, ...closing.map((id) => ({ id, span: 2, mid: 1, closing: true }))];
}

/** Each box's span on wide screens, keyed by box ID. */
export function wideSpans(present) {
  const slots = homeSlots(present);
  const closing = CLOSING_SPANS[slots.filter((slot) => slot.closing).length];
  const spans = pack(slots.map((slot) => (slot.closing ? closing : slot.span)));
  return Object.fromEntries(slots.map((slot, i) => [slot.id, spans[i]]));
}

/** Each box's span on medium screens, keyed by box ID. */
export function midSpans(present) {
  const slots = homeSlots(present);
  const spans = pack(slots.map((slot) => slot.mid), MID_COLUMNS);
  return Object.fromEntries(slots.map((slot, i) => [slot.id, spans[i]]));
}

// id -> class names for the boxes whose span differs from app.css: "span-N" on wide screens, "rail-span-N" on wide
// screens while the open pinned rail replaces the Pinned box (`railed`), and "mid-span-N" on medium screens.
export function homeSpans(present) {
  const wide = wideSpans(present), mid = midSpans(present);
  const rail = present.railed ? wideSpans({ ...present, pinned: false }) : wide;
  return Object.fromEntries(homeSlots(present).flatMap((slot) => {
    const { id } = slot;
    const names = [
      wide[id] !== slot.span && `span-${wide[id]}`,
      rail[id] !== undefined && rail[id] !== wide[id] && `rail-span-${rail[id]}`,
      mid[id] !== slot.mid && `mid-span-${mid[id]}`,
    ].filter(Boolean);
    return names.length ? [[id, names.join(' ')]] : [];
  }));
}
