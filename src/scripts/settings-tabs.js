// Show Appearance before the tabs take ownership of section visibility.
import './glass-choice.js';

const page = document.querySelector('.settings-page');
const nav = page?.querySelector('.settings-nav');
if (nav) {
  const list = nav.querySelector('ol');
  const select = nav.querySelector('select');
  const sections = [...list.querySelectorAll('a')].map((tab) => {
    const id = tab.hash.slice(1);
    return { id, tab, panel: document.getElementById(id) };
  });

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

  const notice = page.querySelector('[data-settings-saved-for]');
  const saved = sections.findIndex(({ id }) => id === notice?.dataset.settingsSavedFor);
  if (saved !== -1) {
    notice.classList.remove('panel');
    sections[saved].panel.querySelector('h2').after(notice);
  }

  const fromHash = () => sections.findIndex(({ tab }) => tab.hash === location.hash);
  const setTabStop = (index) => {
    sections.forEach(({ tab }, current) => { tab.tabIndex = current === index ? 0 : -1; });
  };
  let active;
  const activate = (index, updateHash = false) => {
    active = index;
    setTabStop(index);
    sections.forEach(({ tab, panel }, current) => {
      tab.setAttribute('aria-selected', String(current === index));
      panel.hidden = current !== index;
    });
    const { id, tab } = sections[index];
    select.value = id;
    if (updateHash && (location.search || location.hash !== tab.hash)) {
      history.replaceState(history.state, '', `${location.pathname}${tab.hash}`);
    }
  };

  for (const [index, { tab }] of sections.entries()) {
    tab.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      activate(index, true);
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
          activate(index, true);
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
  select.addEventListener('change', () => activate(select.selectedIndex, true));
  const scrollToTop = () => window.scrollTo({ top: 0, behavior: 'instant' });
  addEventListener('hashchange', () => {
    const index = fromHash();
    if (index === -1) return;
    activate(index, true);
    scrollToTop();
  });

  const hash = fromHash();
  const error = sections.findIndex(({ panel }) =>
    [...panel.querySelectorAll('[role="alert"], [aria-invalid="true"]')].some((element) =>
      element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'));
  activate([error, hash, saved].find((index) => index !== -1) ?? 0);
  select.parentElement.hidden = false;
  page.dataset.settingsTabs = '';
  // The browser may already have jumped to a server-rendered anchor while the module loaded.
  if (hash !== -1) scrollToTop();
}
