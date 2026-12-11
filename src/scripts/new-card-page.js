// The `/cards/new` page with scripts: the empty-title message replaces the browser's bubble. The card dialog does
// the same for its own copy of the form (card-dialog.js).
import { guardTitle } from './card-title.js';

for (const form of document.querySelectorAll('[data-card-panel-kind="new"] form')) {
  if (!form.closest('dialog')) guardTitle(form);
}
