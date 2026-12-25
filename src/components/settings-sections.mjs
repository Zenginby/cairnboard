// The Settings sections in page order, with their i18n keys. Each is one tab; the rows inside keep their own anchors
// (`#settings-language`, `#settings-extensions` and so on), so older links still open the right section.
export const sections = ['general', 'board', 'agents', 'wiki', 'features', 'updates'];
export const sectionKey = (name) => `settings.${name}`;
