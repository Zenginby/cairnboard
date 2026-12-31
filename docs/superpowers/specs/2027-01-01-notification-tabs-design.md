# Notification panel tabs (#306)

Cards, updates and warnings stood one under another in one scroll, so a long group pushed the others out of sight.

## Design (approved by the owner)

- One row of three tabs: Cards, Updates, Warnings. They stay in place when empty, and each has a short empty text.
- Each tab shows its count of new items; the bell shows the total.
- The panel opens on the first tab with something new, otherwise on Cards.
- Showing a tab marks all its items read; cards need not be opened one by one. Tabs not shown keep counting.
- "Clear read" clears the open tab only.
- Tips have no tab: one tip can stand below the cards, as before, when there are no warnings.
- All warnings are listed; the limit of three is gone.
- The tabs never overflow. In a narrow panel the counts move to the tabs' corners, and a label that still does not fit
  is cut with an ellipsis. Titles wrap.
- The header and the tabs stay in place while the list scrolls.

## Approaches

Filter buttons above the single list were considered. The groups would stay mixed and it would be unclear what counts
as read, so tabs were chosen.
