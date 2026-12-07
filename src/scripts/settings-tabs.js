// Show Appearance before the tabs take ownership of section visibility.
import './glass-choice.js';
import { settingsTabList } from './settings-tab-list.js';

const page = document.querySelector('.settings-page');
const nav = page?.querySelector('.settings-nav');
if (nav) {
  const tabs = settingsTabList({
    nav,
    panelFor: (id) => document.getElementById(id),
    onSelect: ({ tab }) => {
      if (location.search || location.hash !== tab.hash) {
        history.replaceState(history.state, '', `${location.pathname}${tab.hash}`);
      }
    },
  });
  const { sections, saved, error } = tabs;

  const fromHash = () => sections.findIndex(({ tab }) => tab.hash === location.hash);
  const scrollToTop = () => window.scrollTo({ top: 0, behavior: 'instant' });
  addEventListener('hashchange', () => {
    const index = fromHash();
    if (index === -1) return;
    tabs.activate(index);
    if (location.search) history.replaceState(history.state, '', `${location.pathname}${location.hash}`);
    scrollToTop();
  });

  const hash = fromHash();
  tabs.show([error, hash, saved].find((index) => index !== -1) ?? 0);
  page.dataset.settingsTabs = '';
  // The browser may already have jumped to a server-rendered anchor while the module loaded.
  if (hash !== -1) scrollToTop();
}
