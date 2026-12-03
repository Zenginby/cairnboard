# Roadmap

What we plan to work on, in rough order. This is a direction, not a promise: plans change, and there are no dates.
Items under **Now** and **Next** link to an issue; add a 👍 there to show interest, or open a [feature request] for
something that is missing. Shipped work is listed in the [CHANGELOG](CHANGELOG.md).

Last reviewed: 0.6.1.

## Now

- **Configurable settings** ([#41]). Board columns, the claim lease, the agents and featured Home projects and the
  agent archive days are set from the Settings page since 0.5.0; wiki check options come next.
- **Pomodoro timer** ([#33]), optional and off by default. Focus and break timer linked to a card, with an optional
  comment on the card when a focus session ends.

## Next

- **Agent board** ([#43]). Show time spent and the last comment on agent cards, and move finished jobs to the top.
  Archiving finished agent cards after a chosen number of days shipped in 0.5.0.
- **Notifications** ([#44]). A floating notification button for finished or failed agent jobs and cards waiting on
  you, with optional browser notifications.
- **Update notice and one-click update** ([#69]). Check for a newer release, show "new version available" on the
  Settings page and in the notification panel, and update with one button: `npm install -g` for a global install,
  `git pull` and a rebuild for a linked checkout, then restart the server. Can be turned off.
- **Stale skill warning** ([#80]). Warn agents and the Settings page when an installed agent skill is older than
  Cairnboard, and refresh unchanged skills as part of an update.
- **Board health report** ([#81]). A read-only `cairn doctor --board` that lists ended claims, stale doing cards,
  agent cards ready for archive and cards with tied or missing positions, each with the command that fixes it.
- **"While you were away" summary** ([#45]) on the home page, and an inbox of cards that wait on your answer.
- **Untrusted content marking** ([#46]). Text that came from outside sources (web captures, imported material) is
  marked as data, not instructions, when agents read it.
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
[#33]: https://github.com/Zenginby/cairnboard/issues/33
[#41]: https://github.com/Zenginby/cairnboard/issues/41
[#43]: https://github.com/Zenginby/cairnboard/issues/43
[#44]: https://github.com/Zenginby/cairnboard/issues/44
[#45]: https://github.com/Zenginby/cairnboard/issues/45
[#46]: https://github.com/Zenginby/cairnboard/issues/46
[#47]: https://github.com/Zenginby/cairnboard/issues/47
[#69]: https://github.com/Zenginby/cairnboard/issues/69
[#80]: https://github.com/Zenginby/cairnboard/issues/80
[#81]: https://github.com/Zenginby/cairnboard/issues/81
