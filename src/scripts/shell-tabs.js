// On narrow screens the tab row scrolls sideways; bring the current tab into view without moving the page.
const tabs = document.querySelector('.app-tabs');
const current = tabs?.querySelector('[aria-current="page"]');
if (tabs && current && tabs.scrollWidth > tabs.clientWidth) {
  tabs.scrollLeft = current.offsetLeft - (tabs.clientWidth - current.offsetWidth) / 2;
}

// Browsers leave a tab that is already partly visible where it is when Tab reaches it, so show the whole tab
// and, inside the row's border and padding, its focus ring.
// A mouse press focuses too: there the row stays, or the tab would leave the pointer before the click.
tabs?.addEventListener('focusin', ({ target }) => {
  if (!target.matches(':focus-visible')) return;
  const tab = target.getBoundingClientRect(), row = tabs.getBoundingClientRect();
  const inset = tabs.clientLeft + parseFloat(getComputedStyle(tabs).paddingLeft);
  const before = row.left + inset - tab.left, after = tab.right - (row.right - inset);
  if (before > 0) tabs.scrollLeft -= before;
  else if (after > 0) tabs.scrollLeft += after;
});
