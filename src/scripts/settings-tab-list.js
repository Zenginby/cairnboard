// Vertical section tabs for Settings, shared by the page (settings-tabs.js) and the window (settings-dialog.js).
// `nav` is the server-rendered `.settings-nav`; `panelFor(id)` finds the section a tab link points at. A tab whose
// section is missing is left out. `onSelect` runs when the reader picks a tab (click, keyboard or the picker).
export function settingsTabList({ nav, panelFor, onSelect = () => {} }) {
  const list = nav.querySelector('ol');
  const select = nav.querySelector('select');
  const sections = [];
  for (const tab of list.querySelectorAll('a')) {
    const id = tab.hash.slice(1);
    const panel = panelFor(id);
    if (panel) sections.push({ id, tab, panel });
    else tab.parentElement.hidden = true;
  }

  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', nav.getAttribute('aria-label'));
  list.setAttribute('aria-orientation', 'vertical');
  for (const { id, tab, panel } of sections) {
    // Once enhanced, fragments select tabs without natively scrolling to or focusing the panels.
    panel.id = `${id}-panel`;
    tab.parentElement.setAttribute('role', 'presentation');
    tab.id = `${id}-tab`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    select.add(new Option(tab.textContent.trim(), id));
  }

  // A "Saved" notice moves into the section it belongs to, so it shows with that tab.
  const notice = nav.parentElement?.querySelector('[data-settings-saved-for]');
  const saved = sections.findIndex(({ id }) => id === notice?.dataset.settingsSavedFor);
  if (saved !== -1) {
    notice.classList.remove('panel');
    sections[saved].panel.querySelector('h2').after(notice);
  }

  const setTabStop = (index) => {
    sections.forEach(({ tab }, current) => { tab.tabIndex = current === index ? 0 : -1; });
  };
  let active = 0;
  const activate = (index) => {
    active = index;
    setTabStop(index);
    sections.forEach(({ tab, panel }, current) => {
      tab.setAttribute('aria-selected', String(current === index));
      panel.hidden = current !== index;
    });
    select.value = sections[index].id;
  };
  const pick = (index) => {
    activate(index);
    onSelect(sections[index]);
  };

  for (const [index, { tab }] of sections.entries()) {
    tab.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      pick(index);
    });
    tab.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      let next;
      switch (event.key) {
        case 'ArrowUp': next = (index + sections.length - 1) % sections.length; break;
        case 'ArrowDown': next = (index + 1) % sections.length; break;
        case 'Home': next = 0; break;
        case 'End': next = sections.length - 1; break;
        case 'Enter':
        case ' ':
          event.preventDefault();
          pick(index);
          return;
        default: return;
      }
      event.preventDefault();
      setTabStop(next);
      sections[next].tab.focus();
    });
  }
  list.addEventListener('focusout', (event) => {
    if (!list.contains(event.relatedTarget)) setTabStop(active);
  });
  select.addEventListener('change', () => pick(select.selectedIndex));

  // A section showing a write error opens first.
  const error = sections.findIndex(({ panel }) =>
    [...panel.querySelectorAll('[role="alert"], [aria-invalid="true"]')].some((element) =>
      element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'));
  const show = (index) => {
    activate(index);
    select.parentElement.hidden = false;
  };
  const index = (id) => sections.findIndex((section) => section.id === id);
  // The section with this id, or the one holding a row with it.
  const find = (id) => {
    const own = index(id);
    return own !== -1 || !id ? own : sections.findIndex(({ panel }) => panel.querySelector(`#${CSS.escape(id)}`));
  };
  return { sections, saved, error, show, activate, index, find };
}
