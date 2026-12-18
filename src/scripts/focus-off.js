import { disableWorkspace } from './focus-sync.js';

const context = document.querySelector('[data-focus-off]');
if (context) void disableWorkspace(context.dataset.scope);
