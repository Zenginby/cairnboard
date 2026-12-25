import { noteProblems, readNotesJson } from '../core/release-notes.mjs';
import { updateCommands, validVersion } from '../core/updates.mjs';

export function githubNotes(version, notes) {
  const [command] = updateCommands('global', version);
  return [
    "**What's new**",
    '',
    ...notes.en.map((line) => `- ${line}`),
    '',
    'Full list of changes and fixes in the [CHANGELOG](https://github.com/Zenginby/cairnboard/blob/main/CHANGELOG.md).',
    '',
    `Update with the button in Settings → Updates, or run \`${command.join(' ')}\`, restart the `
      + 'server and run `cairn post-update` to refresh agent skills.',
  ].join('\n');
}

function main([version, ...extra] = process.argv.slice(2)) {
  if (!validVersion(version) || extra.length) {
    console.error('Usage: npm run release:notes -- X.Y.Z');
    return 1;
  }
  const notes = readNotesJson(version, process.cwd());
  const problems = noteProblems(notes);
  if (problems.length) {
    for (const problem of problems) console.error(`release-notes/${version}.json: ${problem}`);
    return 1;
  }
  console.log(githubNotes(version, notes));
  return 0;
}

if (import.meta.main) process.exitCode = main();
