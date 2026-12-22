# Roadmap

What we plan to work on, in rough order. This is a direction, not a promise: plans change, and there are no dates.
Items under **Now** and **Next** link to an issue; add a 👍 there to show interest, or open a [feature request] for
something that is missing. Shipped work is listed in the [CHANGELOG](CHANGELOG.md).

Last reviewed: 0.11.0.

## Now

- **Release notes after an update** ([#69], [#151]). Since 0.10.0 Cairnboard checks for a new release and updates
  with one button; next, show what changed once the server comes back, and run `cairn backup` (0.11.0) before an
  update.

## Next

- **"While you were away" summary** ([#45]) on the home page, and an inbox of cards that wait on your answer.
- **Break and movement reminders** ([#47]) for the timer: suggested break routines or your own reminders, with active
  hours and days.

## Later

- Assign cards to an agent, and card dependencies (`card list --ready`).
- Time, tokens and estimated cost per agent card.
- Activity heat map on the journal page.
- Read-only static export of a project or the whole folder, and a live demo from the sample data.
- Follow the board from your phone (read-only, paired with a QR code).
- Desktop app.

[feature request]: https://github.com/Zenginby/cairnboard/issues/new?template=feature_request.yml
[#45]: https://github.com/Zenginby/cairnboard/issues/45
[#47]: https://github.com/Zenginby/cairnboard/issues/47
[#69]: https://github.com/Zenginby/cairnboard/issues/69
[#151]: https://github.com/Zenginby/cairnboard/issues/151
