// One short status line outside the live content and dialogs.
let timer = null;
let announcementFrame = 0;

/**
 * @param {string} text
 * @param {{ href?: string, label?: string, duration?: number }} [options]
 */
export function toast(text, { href, label, duration = 6000 } = {}) {
  const node = document.querySelector('[data-app-toast]');
  if (!node) return;
  clearTimeout(timer);
  cancelAnimationFrame(announcementFrame);
  const hide = () => {
    // A pointer on the toast or focus on its link keeps it up until it leaves.
    if (node.matches(':hover, :focus-within')) { timer = setTimeout(hide, 1500); return; }
    node.replaceChildren();
  };
  const show = () => {
    announcementFrame = 0;
    node.replaceChildren(text);
    if (href && label) {
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.textContent = label;
      node.append(' ', anchor);
    }
    timer = setTimeout(hide, duration);
  };
  if (text && node.textContent === text) {
    // Leave one rendered frame empty so assistive technology can announce the same message again.
    node.replaceChildren();
    announcementFrame = requestAnimationFrame(() => { announcementFrame = requestAnimationFrame(show); });
  } else show();
}
