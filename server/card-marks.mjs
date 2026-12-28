import { createHash } from 'node:crypto';
import { waitingChoices } from '../core/entity.mjs';

/** Names an Acceptance item by its text, so a check request can say which item the owner clicked. */
export const mark = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

// A changed recommendation warrants a new review, even if the question did not change.
export function answerOptions(data) {
  const needs = typeof data.needs === 'string' ? data.needs : '';
  const choices = waitingChoices(needs, data.choices);
  const multiChoice = data.multiChoice === true && choices.length > 1;
  return { choices, multiChoice, mark: mark(choices.length ? JSON.stringify([needs, choices, multiChoice]) : needs) };
}
