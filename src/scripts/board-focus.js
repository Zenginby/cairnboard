// Browsers do not scroll a focused element that is already partly visible, so a card in the next
// column could keep focus half outside the horizontally scrolling board. Bring the whole card in.
// A mouse press focuses too: there the card stays, or its button would leave the pointer before the click.
document.addEventListener('focusin', (event) => {
  const card = event.target instanceof Element && event.target.matches(':focus-visible')
    ? event.target.closest('.board .card-face') : null;
  const board = card?.closest('.board');
  if (!board || card.closest('[data-card-revealing]')) return;
  const cardBox = card.getBoundingClientRect();
  const boardBox = board.getBoundingClientRect();
  if (cardBox.left >= boardBox.left && cardBox.right <= boardBox.right) return;
  card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
});
