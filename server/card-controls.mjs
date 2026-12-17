// Turns the Acceptance checkboxes of a rendered card into submit buttons for the page's check forms.
// The renderer marks each such checkbox with its item number (`data-acceptance`); other task boxes stay read-only.
//
// `<input type="checkbox"` with literal quotes occurs only where a real tag starts: serialized text escapes `<`
// and attribute values escape `"`. From a real tag start the quotes pair up, so the match ends at that tag's `>`.
const INPUT = /<input type="checkbox"(?:[^">]|"[^"]*")*>/gu;
// The renderer's line for an evidence reference (#142) that it did not link: `- Evidence: <id>` under an item.
const EVIDENCE = /<li>Evidence: ([^<>&"]+)<\/li>/gu;
const escapeHtml = (value) => String(value).replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);

/**
 * @param {string | null | undefined} html sanitized HTML from the renderer
 * @param {Array<{ checked: boolean, evidence?: string | null, missing?: boolean, href?: string | null }>} items the
 *   card's Acceptance items, in order
 * @param {{ missingLabel?: string }} [options] the text beside a checked item that has no evidence (#142)
 * @returns {{ html: string | null | undefined, wired: Set<number> }} `wired` holds the item numbers that got a button
 */
export function cardControls(html, items, { missingLabel = '' } = {}) {
  const wired = new Set();
  if (html == null || !items.length) return { html, wired };
  const changed = html.replace(INPUT, (input) => {
    const n = Number(input.match(/ data-acceptance="([1-9][0-9]{0,5})"/u)?.[1]);
    // A button needs a name; an item without text keeps its plain box and gets a labelled button below the body.
    const label = input.match(/ aria-label="[^"]+"/u)?.[0];
    const item = items[n - 1];
    if (!item || !label || wired.has(n)) return input;
    wired.add(n);
    return `<button class="card-check" type="submit" form="card-check-${n}" role="checkbox" `
      + `aria-checked="${item.checked === true}"${label}><span aria-hidden="true">${item.checked ? '☑' : '☐'}</span>`
      + '</button>' + (item.missing && missingLabel
      ? `<span class="card-evidence-missing">${escapeHtml(missingLabel)}</span>` : '');
  });
  // An evidence id is plain text in the body; link it to its page. URLs and wiki links come linked from the renderer.
  const targets = new Map(items.filter((item) => item.evidence && item.href)
    .map((item) => [escapeHtml(item.evidence), item.href]));
  const linked = targets.size ? changed.replace(EVIDENCE, (line, value) => (targets.has(value)
    ? `<li>Evidence: <a href="${escapeHtml(targets.get(value))}">${value}</a></li>` : line)) : changed;
  return { html: linked, wired };
}
