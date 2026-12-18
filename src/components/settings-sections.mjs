// The Settings sections in page order (Appearance comes first and is the browser's own card), with their i18n keys.
export const sections = ['language', 'board', 'agents', 'home', 'wiki', 'features', 'extensions', 'updates',
  'shadow', 'danger'];
const headings = { shadow: 'settings.shadowTitle', danger: 'settings.dangerTitle' };
export const sectionKey = (name) => headings[name] ?? `settings.${name}`;
