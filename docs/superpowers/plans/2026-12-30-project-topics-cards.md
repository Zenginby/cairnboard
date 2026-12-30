# Topics on Cards: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project has a short list of topics, a card can belong to one of them, and the CLI and the web interface
count and filter a project's cards by topic.

**Architecture:** `core/topic-names.mjs` holds the rules for keys and labels and touches no files. `core/topic.mjs`
counts cards and edits a project's list. The rule for a card's topic lives in `core/entity.mjs`, inside the write lock,
so the CLI and the web forms behave the same. Pages and commands only show or call these.

**Tech Stack:** Node.js 24.24+, `yaml`, Astro SSR, vanilla JS modules, `node:test`, Playwright headless shell,
`axe-core`.

**Spec:** `docs/superpowers/specs/2026-12-29-project-topics-design.md`, "Step 2" only.

## Global Constraints

- Read `AGENTS.md`, and `DESIGN.md` before UI work. Tokens only; no hand-written colors, spacing, radii or durations.
  A state is always shown with a word, never by color or icon alone.
- `formatVersion` stays the same; `topics` and `topic` are optional. No new dependency. No private name in code, tests
  or messages.
- A label is one line of at most 60 characters. A project has at most 50 topics. `none` is reserved. A key never
  changes after it is made.
- Counts come from cards by column role. Cards in hidden columns are left out everywhere. Nothing is stored.
- Topic commands are ordinary writes: `--actor`, `--if-revision`, `--dry-run`, single-step `undo`; not `dangerous`.
- Every visible string is in both `src/i18n/en.json` and `src/i18n/tr.json`. Forms work without JavaScript.
- `core/` may not import `cli/` or `server/`; `cli/` may not import `server/` (`npm run check:architecture`).
- Browser tests run only with `CAIRN_BROWSER_PATH` set to the Playwright headless shell, never a desktop Chrome. Run
  `npm run build:app` before a page or browser test.
- During a task run only the related test files. Before each commit run `npm test`. Before the pull request also run
  `check:types`, `check:style`, `check:architecture`, `design:lint`, `build:cli`, `build:app`, `check:app` and
  `test:pack`.
- One pull request for all tasks. Do not push or open it until the maintainer asks.

## Decisions the spec left open

1. **Keys of digits only get a prefix:** "2026" becomes `topic-2026`. JavaScript moves number-like object keys to the
   front, which would break the display order, and YAML reads `topic: 2026` as a number.
2. **Numbered keys** start at the number of topics plus one and take the next number that no topic and no card of the
   project has. So a finished card never moves to another topic; a removed topic with a numbered key gets a new key
   when it is added again.
3. **A topic that is not in the project** is listed while an open card has it. If only finished cards have it, no list
   shows it; the cards themselves still do.
4. **A topic choice on the card form names its project** (`payments/p-3k9x2m`), so a form sent without JavaScript cannot
   put project A's "payments" on a card of project B.
5. **The first topic can be added on the web:** the project edit form always has a closed "Topics" part with the "New
   topic" field, the one exception to "a project without topics shows none of this". The form for a new project does
   not have it. The spec now says so.
6. **The board's topic buttons** show topics that have a card on the board, and the chosen one.
7. **The agents project's page** has no Topics box: its cards are on the agent board, not on the owner's.

## Review Focus

1. Two agents add a topic at the same moment: both topics stay. (Task 2)
2. Topics named "2026", "True" or "支付": the order stays, the card finds its topic again, and "API 文档" and "API 测试"
   remain distinct. (Task 1)
3. A card names its project by path (`@projects/acme`) and `card update --project acme` runs: the project did not
   change, so the topic stays. (Task 2)
4. On the card form the user picks another project, then goes back: the topic they had is chosen again, not cleared.
   (Task 5)
5. A project file with a label over 60 characters, typed by hand: other topics can still be added and the project form
   can still be saved. (Tasks 1 and 5)

## Files

| File | Responsibility |
| --- | --- |
| `core/topic-names.mjs` (new) | Read and change a list of topics: keys, labels, matching. Pure. |
| `core/topic.mjs` (new) | Counts by topic; add, rename and remove in a project. |
| `core/edit-distance.mjs` (moved from `cli/`) | Closest names, now also for topics. |
| `core/entity.mjs`, `core/card.mjs` | The card's topic rule on every write; the `topic` filter. |
| `core/presets.mjs`, `core/board-health.mjs` | Turkish field names; `topic_unknown`. |
| `cli/commands/topic.mjs` (new) | The four `topic` commands. |
| `cli/commands/write.mjs`, `cli/registry.mjs`, `cli/output.mjs` | `--topic`, help, plain output. |
| `core/agent.mjs` | The agent command list. |
| `cli/views.mjs`, `server/read.mjs` | Topic filter of the board; topics for the pages. |
| `src/components/ProjectTopics.astro` (new) | The Topics box. |
| `src/components/CardTopicField.astro` (new), `src/scripts/card-topic.js` (new) | The Topic choice on card forms. |
| `server/cards.mjs`, `server/projects.mjs`, `src/components/ProjectForm.astro` | The forms' writes. |

---

### Task 1: Topic names

**Files:**
- Create: `core/topic-names.mjs`; move `cli/edit-distance.mjs` to `core/edit-distance.mjs` and change its two imports
  (`cli/registry.mjs`, `cli/commands/docs.mjs`)
- Modify: `core/presets.mjs` (`tr-wiki.fields`: `topics: 'konular', topic: 'konu'`), `cli/registry.mjs` (`fields`:
  `topics` for a project, `topic` for a card)
- Test: `test/topic-names.test.mjs` (new), `test/schema.test.mjs`, `test/detect.test.mjs`,
  `test/cli-contract.test.mjs` (the expected `fields` of `cairn schema`)

**Interfaces:**
- Produces, all in `core/topic-names.mjs`. A `Topic` is `{ key: string, label: string }`; a list keeps display order.
  - `NO_TOPIC = 'none'`, `TOPIC_LABEL_MAX = 60`, `TOPICS_MAX = 50`
  - `topicKey(text: string): string | null`: the `slugify` result; `topic-<digits>` when it is digits only; `null` when
    after `foldTr` there are no letters or digits or any letter or digit falls outside `a-z` and `0-9`.
  - `readTopics(value: unknown): Topic[]` for a map, a list or a single value; never throws. When `topicKey` returns
    `null`, assign a numbered key that no other entry has or gets from its own name.
  - `cardTopic(topics, value: unknown): { key: string, label: string, known: boolean } | null`
  - `findTopic(topics, ref: string): Topic | null`: by key, then `topicKey(ref)`, then label. For labels that fit a
    key, `labelText` compares the `foldTr` result. For all others it compares the lower-case NFKC text
    without invisible characters, since `foldTr` drops marks that make another letter there ("ハン" and "パン").
  - `closestTopics(topics, ref: string, limit = 5): Topic[]`: labels or keys that contain the text first, then by
    `editDistance`
  - `withTopic(topics, label, usedKeys?: Iterable<string>): { topics: Topic[], topic: Topic }`,
    `withLabel(topics, key, label): Topic[]`,
    `withoutTopic(topics, key): Topic[]`: new lists. They throw `validation` with `details.reason` `topic_label`,
    `topic_taken`, `topic_reserved` or `topics_full`; `topic_taken` names the other topic in its `hint`.
  - `checkLabel(topics, key: string | null, label): string`: the trimmed label, or the errors above. `key` is the topic
    being named, which may keep its own name. Only this label is checked, never the others.
  - `topicsField(topics): Record<string, string> | undefined`: the front matter value; `undefined` for an empty list
  - `unknownTopic(topics, ref): CairnError`: `validation`, `details.reason = 'topic_unknown'`, `hint` with the closest
    topics as `key (label)` and `` Add it with `cairn topic add` `` followed by the quoted text. It is here because
    `core/entity.mjs` needs it and `core/topic.mjs` imports that file.

- [ ] **Step 1: Write the failing tests** in `test/topic-names.test.mjs`

```js
const two = [{ key: 'payments', label: 'Payments' }, { key: 'new-site', label: 'New site' }];

test('reads a map and a hand-written list in display order', () => {
  assert.deepEqual(readTopics({ payments: 'Payments', 'new-site': 'New site' }), two);
  assert.deepEqual(readTopics(['Payments', 'New site']), two);
  assert.deepEqual(readTopics({ 'New Site': 'New site' }), [two[1]]);
  assert.deepEqual(readTopics(['Site', 'site', { a: 1 }, '']), [{ key: 'site', label: 'Site' }]);
  assert.deepEqual(readTopics(['Site', '支付']).map(({ key }) => key), ['site', 'topic-2']);
  assert.deepEqual(readTopics({ payments: null, none: 'None' }), [{ key: 'payments', label: 'payments' }]);
  assert.deepEqual(readTopics('Payments'), [two[0]]);
  for (const value of [undefined, null, '']) assert.deepEqual(readTopics(value), []);
});

test('keys survive YAML and object order', () => {
  assert.equal(topicKey('2026'), 'topic-2026');
  assert.equal(topicKey('支付'), null);
  let topics = two;
  for (const label of ['2026', 'True', '支付', '配送']) ({ topics } = withTopic(topics, label));
  assert.deepEqual(topics.map(({ key }) => key),
    ['payments', 'new-site', 'topic-2026', 'true', 'topic-5', 'topic-6']);
  const text = setFields('---\ntitle: A\n---\n', { topics: topicsField(topics) });
  assert.deepEqual(readTopics(parseFile(text).data.topics), topics);
});

test('a card value is a key, then a slug, else an unknown topic', () => {
  assert.deepEqual(cardTopic(two, 'payments'), { ...two[0], known: true });
  assert.deepEqual(cardTopic(two, 'Payments'), { ...two[0], known: true });
  assert.deepEqual(cardTopic(two, 'POS'), { key: 'POS', label: 'POS', known: false });
  assert.deepEqual(cardTopic([{ key: 'topic-2026', label: '2026' }], 2026),
    { key: 'topic-2026', label: '2026', known: true });
  assert.deepEqual(cardTopic(two, ['a']), { key: '["a"]', label: '["a"]', known: false });
  for (const value of [undefined, null, '', ' ', 'none']) assert.equal(cardTopic(two, value), null);
});

test('names cannot become ambiguous', () => {
  const renamed = withLabel(two, 'payments', 'Billing');
  assert.deepEqual(renamed[0], { key: 'payments', label: 'Billing' });
  const reason = (fn) => { try { fn(); } catch (error) { return error.details.reason; } return null; };
  assert.equal(reason(() => withTopic(renamed, 'Payments')), 'topic_taken');
  assert.equal(reason(() => withTopic(renamed, 'BILLING')), 'topic_taken');
  assert.equal(reason(() => withLabel(renamed, 'new-site', 'Billing')), 'topic_taken');
  assert.equal(reason(() => withLabel(renamed, 'payments', 'Payments')), null);
  assert.equal(reason(() => withTopic(two, 'None')), 'topic_reserved');
  for (const label of ['', ' ', 'a\nb', 'x'.repeat(61)]) {
    assert.equal(reason(() => withTopic(two, label)), 'topic_label');
  }
  const full = Array.from({ length: 50 }, (_, i) => ({ key: `t${i}`, label: `T${i}` }));
  assert.equal(reason(() => withTopic(full, 'One more')), 'topics_full');
});

test('one long label typed by hand does not block the others', () => {
  const topics = readTopics({ long: 'x'.repeat(80), site: 'Site' });
  assert.equal(topics[0].label.length, 80);
  assert.equal(withTopic(topics, 'Payments').topics.length, 3);
});

test('finds by key, slug and label, and ranks the closest', () => {
  const topics = withLabel(two, 'payments', 'Billing');
  for (const ref of ['payments', 'Payments', 'billing']) assert.equal(findTopic(topics, ref).key, 'payments');
  assert.equal(findTopic(topics, 'POS'), null);
  assert.deepEqual(closestTopics(two, 'site').map(({ key }) => key), ['new-site', 'payments']);
  assert.equal(closestTopics(two, 'Payment')[0].key, 'payments');
});
```

In `test/schema.test.mjs`: with the `tr-wiki` schema, `readCanonical` of `{ konular: { a: 'A' }, konu: 'a' }` gives
`topics` and `topic`. In `test/detect.test.mjs`: `extendDetection` on a saved Turkish schema without the two names adds
both.

- [ ] **Step 2: Run them:**
  `node --test test/topic-names.test.mjs test/schema.test.mjs test/detect.test.mjs test/cli-contract.test.mjs`.
  Expected: FAIL, the module is missing.
- [ ] **Step 3: Implement** the module, the two preset names and the move. Displayed text goes through `stripHidden` and
  `oneLine`. A value that is not text or a number becomes its JSON. Use `Object.hasOwn`, since `constructor` is a valid
  key.
- [ ] **Step 4: Run them again,** with `npm run check:architecture`. Expected: PASS.
- [ ] **Step 5: Commit:** `Topics: names and keys of a project's topics`

---

### Task 2: Cards belong to a topic

**Files:**
- Create: `core/topic.mjs`
- Modify: `core/entity.mjs` (`draft`, `update`), `core/card.mjs` (`listCards`), `core/board-health.mjs`
- Test: `test/topic.test.mjs` (new), `test/card.test.mjs`, `test/board-health.test.mjs`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `entity.update(…, opts)` takes `opts.derive?: (data) => object`. It runs under the write lock with the file's
    current canonical data, and its result is merged over `patch`. The topic list is changed only this way. With
    `derive`, `update` waits for a busy file through `retryWhileLocked`, as `claimCard` does. Without it, `update` works
    as today.
  - `entity.cardTopicPatch(ctx, current: object, patch: object): { changes: object, warnings: string[] }`, used by
    `draft` (with `current = {}`) and inside `update`'s lock. `changes` may hold `topic`.
  - `listCards(ctx, { project, topic, … })`: `project` is a ref string, as today; `topic` is a key, an unknown topic's
    text, or `none`, and needs `project`.
  - In `core/topic.mjs`, where `projectRef` is a ref string and `project` is an entity from `resolve`. A function given
    an entity reads the project again by its path, so an old object never gives old topics and a project whose id was
    not made by Cairnboard works too:
    - `topicCounts(ctx, project, cards?): { topics: Array<Topic & { known: boolean, todo: number, doing: number,
      done: number }>, none: { todo: number, doing: number, done: number } }`: declared topics in order, then unknown
      ones with an open card, by text
    - `addTopic(ctx, projectRef, label, opts)`, `renameTopic(ctx, projectRef, topicRef, label, opts)`,
      `removeTopic(ctx, projectRef, topicRef, opts)`: the `update` result plus `topic: Topic` and
      `cards: { open: number, done: number }`, the cards that carry the key. `opts` is `{ ifRevision, dryRun }`.
    - `openCardsOf(ctx, project, key): Array<{ id, ref, title }>`
    - `usedKeys(ctx, project): Set<string>`: the `topic` values of all its cards, hidden columns included. Every caller
      of `withTopic` that writes passes it.

Rules of `cardTopicPatch`:

| Write | Result |
| --- | --- |
| `patch.topic` is text | The key `findTopic` gives in the target project; `unknownTopic` if none |
| `patch.topic` is there but empty (`undefined`, `null`, `''`) or `none` | Topic removed, no warning |
| `patch.topic` is text and the card has no project | `validation`, reason `topic_no_project` |
| The project changes (another one, or none) and the patch has no `topic` | Topic removed; warning `topic_removed` |
| The project has the same text, or another form of the same file | The topic stays |
| Anything else, such as a `now` update | No change; a value typed by hand is left as it is |

The warning is given only when the card had a topic.

"Open" is a visible column with the role `todo` or `doing`. `removeTopic` refuses while an open card uses the topic:
`validation`, reason `topic_in_use`, `hint` with up to five card ids.

- [ ] **Step 1: Write the failing tests** in `test/topic.test.mjs`. A helper creates projects Acme and Orbit, both with
  the topic Payments, and gives `add(title, fields)`.

```js
test('renaming changes one file and leaves a claimed card alone', () => {
  const card = add('Provider answer', { project: acme.id, topic: 'Payments' });
  assert.equal(card.data.topic, 'payments');
  claimCard(asActor('cli:codex'), card.id);
  const before = files();
  renameTopic(ctx, acme.id, 'payments', 'Billing');
  assert.deepEqual(changed(before, files()), [acme.path]);
  assert.equal(topicCounts(ctx, acme).topics[0].label, 'Billing');
  assert.equal(topicCounts(ctx, acme).topics[0].doing, 1);
});

test('an unknown topic is refused with the closest ones', () => {
  assert.throws(() => add('A', { project: acme.id, topic: 'Paymnt' }), (error) => error.exit === 5
    && error.details.reason === 'topic_unknown' && /payments \(Payments\).*cairn topic add/su.test(error.details.hint));
  assert.throws(() => add('A', { topic: 'payments' }), (error) => error.details.reason === 'topic_no_project');
});

test('another project removes the topic, the same project does not', () => {
  const card = add('A', { project: acme.id, topic: 'payments' });
  const same = update(ctx, 'card', card.id, { project: `@${acme.path.slice(0, -3)}` });
  assert.equal(topicOf(card), 'payments');
  assert.ok(!same.warnings.includes('topic_removed'));
  const moved = update(ctx, 'card', card.id, { project: orbit.id });
  assert.equal(topicOf(card), undefined);
  assert.ok(moved.warnings.includes('topic_removed'));
  update(ctx, 'card', card.id, { project: acme.id, topic: 'payments' });
  assert.equal(topicOf(card), 'payments');
  undo(ctx);
  assert.equal(topicOf(card), undefined);
});

test('remove waits for open cards, keeps finished ones and adding again counts them', () => {
  const open = add('Open', { project: acme.id, topic: 'payments' });
  add('Finished', { project: acme.id, topic: 'payments', column: 'done' });
  assert.throws(() => removeTopic(ctx, acme.id, 'payments'), (error) => error.details.reason === 'topic_in_use'
    && error.details.hint.includes(open.id));
  update(ctx, 'card', open.id, { topic: undefined });
  removeTopic(ctx, acme.id, 'payments');
  assert.deepEqual(topicCounts(ctx, acme).topics, []);
  assert.deepEqual(addTopic(ctx, acme.id, 'Payments').cards, { open: 0, done: 1 });
});
```

  And these, by name:
  - `counts leave out hidden columns and list an unknown topic while it is open`: 60 done, one archived, two to-do and
    one `topic: POS` card give `payments` `{ todo: 2, doing: 0, done: 60 }` and an unknown `POS` with `todo: 1`; after
    the POS card is done it is no longer listed. For each listed key and `none`, the length of
    `listCards(ctx, { project, topic, includeDone: true })` without hidden columns equals the counts.
  - `a hand-written list becomes a map with the next topic command`: `topics: [Payments, Site]` plus `addTopic('Docs')`
    gives `topics: {payments: Payments, site: Site, docs: Docs}` in the file.
  - `topics added at the same moment are all kept`: five parallel `cairn topic add` processes all exit 0 and all five
    labels are in the file. It needs the command, so write it in Task 3.
  - `a numbered key is never given to another topic`: 支付 (`topic-2`) has a finished card and is removed; `addTopic`
    of 配送 gives `topic-3`, and the finished card belongs to no listed topic.
  - `a dry run and a stale revision write nothing`: files are unchanged; the second throws `conflict`.

  In `test/card.test.mjs`: a card with `topic: POS` typed by hand accepts a `now` update and keeps `POS`. In
  `test/board-health.test.mjs`: an open card with `topic: POS` gives
  `{ kind: 'topic_unknown', severity: 'warning', detail: 'topic POS is not in its project' }` and the fix
  `cairn card update <id> --topic '<topic>'`; a done card, an archived card, a card without a project and a card with
  `topic: Payments` give none.

- [ ] **Step 2: Run them:** `node --test test/topic.test.mjs test/card.test.mjs test/board-health.test.mjs`.
  Expected: FAIL, `core/topic.mjs` is missing.
- [ ] **Step 3: Implement.** Compare projects by the path `resolve` returns; a project that no longer resolves counts as
  different. `topicCounts` and `listCards` read a card's topic only through `cardTopic`. `boardHealth` reads the
  projects once. The topic in `detail` is cleaned and cut to 60 characters.
- [ ] **Step 4: Run them again,** with `test/entity.test.mjs` and `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit:** `Topics: cards, counts and board health`

---

### Task 3: Commands

**Files:**
- Create: `cli/commands/topic.mjs` (`topicCommands({ string })`, registered as `docsCommands()` is)
- Modify: `cli/registry.mjs`, `cli/commands/write.mjs`, `cli/output.mjs`, `core/agent.mjs` (`commandLine`),
  `docs/cli.md`, `docs/tr/cli.md`, `docs/wiki.md`, `docs/tr/wiki.md`
- Create: `changelog.d/card-topics.added.md`
- Test: `test/topic-cli.test.mjs` (new), `test/cli-contract.test.mjs`, `test/skill-contract.test.mjs`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `cairn topic list`, `topic add <label>`, `topic rename <topic> <label>`, `topic rm <topic>`;
  `--topic` on `card add`, `card update` and `card list`.

`--json` data:
- `topic list`: `{ project: { id, title }, items: [{ key, label, known, todo, doing, done }],
  none: { todo, doing, done } }`
- `topic add`, `rename`, `rm`: the project summary other writes give, plus `topic: { key, label }` and
  `cards: { open, done }`

Behavior:

- The project is `--project`, else the linked project, as in `card add`. Without either: `usage` (exit 2), "Choose a
  project with --project." The same applies to `card list --topic`.
- `topic list --compact` gives `key`, `label` and `todo/doing/done` separated by tabs, then `none`. For people it is a
  table with the headings Key, Topic, To do, Doing, Done; an unknown topic's label ends with "(not in the project)".
- `card list --topic <topic>` takes a key, a label, `none`, or the exact text of an unknown topic that a card of the
  project has. Anything else is `unknownTopic`. It follows `--all` as the other filters do.
- `card update --topic ''` removes the topic. `card add --topic ''` adds none.
- `card show` for people prints a `topic:` line after `needs:`.
- `card update --dry-run` shows the topic the write would leave, through `cardTopicPatch`.
- Help: the four commands follow `project doc` in the group Board. `generalOptions` shows `--project` for them, and
  `--if-revision` for `topic add`, since the project file already exists.
- `commandLine` prints `--project <project-id>` for topic commands, quotes `<topic>` and `<label>`, and leaves out the
  `--title` it gives to every other `add`.

- [ ] **Step 1: Write the failing tests** in `test/topic-cli.test.mjs`

```js
test('an agent adds a topic, files a card and reads the counts', async () => {
  const added = await run(['topic', 'add', 'Payments', '--project', acme, '--actor', 'codex', '--json']);
  assert.deepEqual(added.json.data.topic, { key: 'payments', label: 'Payments' });
  await run(['card', 'add', '--title', 'A', '--project', acme, '--topic', 'payments', '--actor', 'codex', '--json']);
  await run(['card', 'add', '--title', 'B', '--project', acme, '--actor', 'codex', '--json']);
  const { data } = (await run(['topic', 'list', '--project', acme, '--json'])).json;
  assert.deepEqual(data.items,
    [{ key: 'payments', label: 'Payments', known: true, todo: 1, doing: 0, done: 0 }]);
  assert.deepEqual(data.none, { todo: 1, doing: 0, done: 0 });
  assert.equal((await titles(['--topic', 'payments'])).join(), 'A');
  assert.equal((await titles(['--topic', 'none'])).join(), 'B');
});

test('a wrong topic exits 5, a missing project exits 2', async () => {
  const wrong = await run(['card', 'list', '--project', acme, '--topic', 'POS', '--json']);
  assert.equal(wrong.code, 5);
  assert.match(wrong.json.error.hint, /payments \(Payments\)/u);
  assert.equal((await run(['card', 'list', '--topic', 'payments', '--json'])).code, 2);
  assert.equal((await run(['topic', 'list', '--json'])).code, 2);
});

test('moving a card reports the removed topic and undo brings it back', async () => {
  const moved = await run(['card', 'update', card, '--project', orbit, '--actor', 'codex', '--json']);
  assert.ok(moved.json.warnings.includes('topic_removed'));
  await run(['undo', '--actor', 'codex', '--json']);
  assert.equal((await run(['card', 'show', card, '--json'])).json.data.content.topic, 'payments');
});
```

  And these, by name: `topics added at the same moment are all kept` (Task 2); `the linked project is the default`;
  `rename and rm take a label`; `after a rename the old name is refused for a new topic`;
  `a stale --if-revision exits 4 and --dry-run writes nothing`; `card show prints the topic`.

  Extend `test/cli-contract.test.mjs` with the group order, the options shown by `cairn help topic add`, and the new
  commands and `--topic` options in the expected `cairn schema`; the frozen snapshot file itself does not change. In
  `test/skill-contract.test.mjs` add a topic to the fixture project and the values `<topic>` and `<label>`; every line
  of the agent command list must run with `--dry-run`, and both files stay under 12 KB.

- [ ] **Step 2: Run them:**
  `node --test test/topic-cli.test.mjs test/cli-contract.test.mjs test/skill-contract.test.mjs`. Expected:
  FAIL, unknown command `topic`.
- [ ] **Step 3: Implement.** `agents/skill-template.md` does not change; the guide text is step 3 of the spec.
- [ ] **Step 4: Run them again,** with `test/cli-write.test.mjs` and `test/cli-human.test.mjs`. Expected: PASS.
- [ ] **Step 5: Document.** In both CLI docs, a part "Topics" under "Project and board commands": the commands of the
  spec, what a key is, unknown topics, what moving a card and `topic rm` do, and `topic_unknown` in the
  `doctor --board` text. In both wiki docs: `tr-wiki` stores them as `konular` and `konu`, and an existing Turkish
  folder uses the English names until its owner runs `init --detect`. The changelog line: "Projects can have topics:
  `cairn topic` manages them, `--topic` files and filters cards, and the project page and the board show the counts."
- [ ] **Step 6: Commit:** `Topics: cairn topic and --topic on cards`

---

### Task 4: Topics on the project page and the board

**Files:**
- Create: `src/components/ProjectTopics.astro`
- Modify: `cli/views.mjs` (`boardView`), `server/read.mjs` (`projectCover`, `board`, the card's document),
  `src/pages/projects/[id].astro`, `src/pages/board.astro`, `src/components/BoardColumns.astro`,
  `src/components/EntityMeta.astro`, `src/layouts/AppShell.astro`, `src/styles/app.css`, `src/i18n/en.json`,
  `src/i18n/tr.json`
- Test: `test/topic-pages.test.mjs` (new), `test/project-cover.test.mjs`

**Interfaces:**
- Consumes: `topicCounts`, `readTopics`, `cardTopic`, `NO_TOPIC`.
- Produces:
  - `boardView(ctx, opts, { scope, project, topic })`: `topic?: (card) => boolean`, applied together with the project,
    before a done column is cut to its 50 newest. The archive link's count ignores `topic`, since it opens the whole
    archive.
  - `read.board({ scope, project, topic })`: with a project it adds
    `data.topics: Array<{ key, label, known, open: number, doing: number, total: number }>`, whose last item may be
    `{ key: 'none', … }`, and `data.topic: string | null`. Each card gets `card.topic: { label, known } | null`.
  - `read.project(id)`: `data.topics`, the same list
  - `read.card(id)`: `data.topic: { label, known } | null`; `null` for a card without a project, whatever its file says

Behavior:
- The list holds the declared topics, unknown topics with an open card, and `none` last when a counted card has no
  topic. It is empty when there is no declared and no unknown topic, and always for the agents project.
- **Project page:** `ProjectTopics` is the first panel of the first column, above the open cards; it is not drawn for an
  empty list. A row has the label, "{n} open" and, when above zero, "{n} in progress". An unknown topic also has the
  words "not in the project". "No topic" is a row only when it has an open card. A row links to
  `/board?project=<id>&topic=<key>`.
- **Board:** with a project and a non-empty list, the toolbar has a GET form of submit buttons, as the journal's project
  filter works, drawn as the board's priority buttons (`board-filter-group`, `board-filter-pill`, `aria-pressed`):
  "All", then the topics with `total > 0` and the chosen one.
  The form keeps `project` and `columns`. An unknown `topic` value, or `topic` without `project`, shows the board
  without a topic filter, as an unknown project does today.
- A card on a one-project board has a topic chip after its project chip. The board of all projects does not change.
- "Add card" links and the page's new-card button carry `topic=<key>` when a declared topic is chosen. `AppShell` gets
  the property `newCardTopic = ''` for that.
- The archive board has no topic buttons and ignores `topic`; the link to it does not carry one.

| Key | English | Turkish |
| --- | --- | --- |
| `topic.title` | Topics | Konular |
| `topic.none` | No topic | Konusuz |
| `topic.unknown` | not in the project | projede yok |
| `topic.open` | {n} open | {n} açık |
| `topic.doing` | {n} in progress | {n} sürüyor |
| `topic.label` | Topic | Konu |
| `board.filterTopic` | Filter by topic | Konuya göre süz |

- [ ] **Step 1: Write the failing tests** in `test/topic-pages.test.mjs`, with the app and cookie helpers of
  `test/server-cards.test.mjs`. The fixture has three done Site cards, then 60 newer done, one archived and two open
  Payments cards, one open card without a topic and one with `topic: POS`.

```js
test('counts agree between topic list, the project page and the filtered board', async () => {
  const cli = topicCounts(ctx, acme);
  const page = (await read.project(acme.id)).data.topics;
  for (const { key, todo, doing, done } of [...cli.topics, { key: 'none', ...cli.none }]) {
    const row = page.find((item) => item.key === key);
    assert.deepEqual([row.open, row.doing, row.total], [todo + doing, doing, todo + doing + done], key);
    const { columns } = (await read.board({ scope: 'owner', project: acme.id, topic: key })).data;
    assert.equal(columns.reduce((sum, column) => sum + column.total, 0), row.total, key);
  }
});

test('the done column is filtered before it is cut to 50', async () => {
  // The 60 newer done Payments cards must not push the Site cards out.
  const { columns } = (await read.board({ scope: 'owner', project: acme.id, topic: 'site' })).data;
  assert.equal(columns.find(({ role }) => role === 'done').cards.length, 3);
});
```

  And these page tests, by name:
  - `a row opens the board of that topic`: `href="/board?project=…&amp;topic=payments"`, and that page has the button
    Payments with `aria-pressed="true"` and only its cards.
  - `an unknown topic is listed under its own text`: `POS` and "projede yok" on the project page, and `?topic=POS` shows
    its card. A topic text with `&`, `<` and `/` is escaped in the page and works in the link.
  - `finishing a card changes the count with no other write`: after `doneCard` the row's open count drops by one and
    only the card's file changed.
  - `a project without topics looks as today`: its page, its board, `/board`, `/board?topic=payments` and its card's
    page contain none of `data-project-topics`, `data-board-topics` and `topic-chip`.
  - `an unknown topic address shows the whole project board`.

- [ ] **Step 2: Run them:** `npm run build:app && node --test test/topic-pages.test.mjs test/project-cover.test.mjs`.
  Expected: FAIL, `topics` is undefined.
- [ ] **Step 3: Implement.** One function in `server/read.mjs` turns `topicCounts` into the list for both pages. Mark
  the box `data-project-topics` and the form `data-board-topics`; `topic-chip` takes the tokens of the neutral chip.
- [ ] **Step 4: Run them again,** with `test/board-filter.test.mjs` and `test/board-lanes.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit:** `Topics: project page box and board filter`

---

### Task 5: Topics in the forms

**Files:**
- Create: `src/components/CardTopicField.astro`, `src/scripts/card-topic.js`
- Modify: `server/cards.mjs`, `server/projects.mjs`, `src/pages/cards/new.astro`, `src/pages/cards/[id]/edit.astro`,
  `src/components/ProjectForm.astro`, `src/scripts/card-dialog.js`, `src/i18n/en.json`, `src/i18n/tr.json`,
  `docs/web-interface.md`, `docs/tr/web-arayuzu.md`
- Test: `test/topic-forms.test.mjs` (new), `test/topic-browser.test.mjs` (new), `test/server-projects.test.mjs`

**Interfaces:**
- Consumes: `entity.update` with `derive`, `cardTopicPatch`'s rules, `withTopic`, `withLabel`, `withoutTopic`,
  `openCardsOf`, `usedKeys`, `readTopics`, `cardTopic`.
- Produces:
  - Card form field `topic`: `''`; `<key>/<project>`, split at the first `/`; or `?`, the topic the card has now when no
    other option stands for it (an unknown topic, or a project that is not in the list). The card's topic always has a
    selected option. `<project>` is exactly the value of that project's option in Project, which on the edit form may be
    a path such as `@projects/acme`. The server compares projects by the path `resolve` returns.
  - The routes `/cards` and `/cards/<id>` accept a form without `topic`, so a page opened before the update still saves.
  - `cards.view(…)` adds `topicGroups: Array<{ project: string, title: string, topics: Topic[] }>`, only projects with
    topics, and `topic: string`, the value above for the card
  - Project form fields `topic:<key>` and `topicNew`, on the edit form only and optional
  - `syncTopics(form: HTMLFormElement): void` in `card-topic.js`

**Card form.** `CardTopicField` is a select after Project, with "No topic" and one `optgroup` per project. It is not
drawn when no listed project has topics and the card has none. The server decides:

| Sent topic | Project | Write |
| --- | --- | --- |
| Same as the card's, or no field | Same | Topic untouched |
| Same as the card's, or no field | Changed | No `topic` in the patch; the core removes it |
| `''` | Any | Topic removed |
| Another topic of the sent project | Any | Its key |
| Anything else | Any | Refused, `card.invalidTopic` |

A refusal for the topic has a `view` (`{ url, values, message }`, as `/waiting` uses): the same form comes back with
status 400, every typed value, the revision it was opened with and the message in an element with `role="alert"` and
`data-form-error`. The dialog's `messageOf` reads that element first, so there the form stays and the message shows.
`/cards/new?project=…&topic=<key>` preselects the topic, and the "add another" address keeps it.

**`syncTopics`** runs when the form is ready and when Project changes: in the dialog through `card-dialog.js`, and on
the new-card and edit pages through a script tag for `card-topic.js` (the edit page has no script today). It takes the
other projects' groups out of the select, since Safari shows hidden options, and hides the field when nothing is left
to choose. It remembers the choice made for each project, so going back to a project selects its topic again.

**Project form.** The edit form has `<details>` "Topics": one text field per topic with the label Topic name, the hint,
and New topic; it is open when the project has topics. The server compares each sent name with the file, leaves equal
ones alone, removes an emptied one, renames, adds, and checks each changed name against the final list, so the order of
the fields does not matter. Everything is one write with the title and text. A field for a key the project no longer has
is the usual conflict. Raise `bodyLimit` by 64 KB for the new fields.

New strings, English then Turkish:

- `card.topic`
  - Topic (optional)
  - Konu (isteğe bağlı)
- `card.invalidTopic`
  - The chosen project does not have this topic. Choose one of its topics or "No topic".
  - Seçtiğin projede bu konu yok. Projenin bir konusunu ya da "Konusuz"u seç.
- `projectForm.topicName`
  - Topic name
  - Konu adı
- `projectForm.topicNew`
  - New topic
  - Yeni konu
- `projectForm.topicsHint`
  - Clear a name to remove the topic. Renaming a topic does not change its cards.
  - Konuyu kaldırmak için adını sil. Adını değiştirmek kartlarını etkilemez.
- `projectForm.invalidTopic`
  - A topic name is one line of at most 60 characters. A project can have 50 topics.
  - Konu adı tek satır ve en çok 60 karakter olmalı. Bir projede 50 konu olabilir.
- `projectForm.topicTaken`
  - Another topic already uses this name, or was first created with it.
  - Bu ad başka bir konunun adı ya da o konu ilk bu adla açılmış.
- `projectForm.topicInUse`
  - An open card still uses the topic you removed. Finish the card or change its topic first.
  - Kaldırdığın konuyu açık bir kart kullanıyor. Önce kartı bitir ya da konusunu değiştir.

- [ ] **Step 1: Write the failing server tests** in `test/topic-forms.test.mjs`, one per row of the first table, plus
  these. Acme has Payments and Site, Orbit has Payments, and the card is in Acme with the topic Payments:

```js
test('a topic of another project brings the form back with everything typed', async () => {
  const answer = await post(`/cards/${card.id}`, { ...form, title: 'New title', project: orbit.id,
    topic: `site/${acme.id}` });
  assert.equal(answer.status, 400);
  assert.match(answer.body, /data-form-error/u);
  assert.match(answer.body, /value="New title"/u);
  assert.match(answer.body, new RegExp(`name="revision" value="${form.revision}"`, 'u'));
  assert.equal(resolve(ctx, 'card', card.id).revision, form.revision);
});

test('the project form renames, removes and adds in one write', async () => {
  const answer = await post(`/projects/${acme.id}`, { ...projectForm, 'topic:payments': 'Billing', 'topic:site': '',
    topicNew: 'Docs' });
  assert.equal(answer.status, 303);
  assert.deepEqual(readTopics(resolve(ctx, 'project', acme.id).data.topics),
    [{ key: 'payments', label: 'Billing' }, { key: 'docs', label: 'Docs' }]);
  undo(owner);
  assert.equal(resolve(ctx, 'project', acme.id).revision, projectForm.revision);
});
```

  - `a new card is filed under the chosen topic` and `"add another" keeps the topic`
  - `an unknown topic survives an edit of the title` (`?` is sent back)
  - `a card that names its project by path keeps its topic after a title edit`, for `@projects/acme` and
    `@projects/acme.md`
  - `two topics can swap names that neither was created with`; `Payments and Site cannot swap names`
  - `removing a topic an open card uses is refused`; `a taken name is refused`
  - `a long label typed by hand does not block the form`
  - `a form without topic fields saves as before`, for both forms
  - `the edit form of a project without topics has a closed Topics part; the new-project form has none`

- [ ] **Step 2: Write the failing browser test** in `test/topic-browser.test.mjs`, with the setup of
  `test/project-form-browser.test.mjs`, at 1280 px and 390 px:
  - keyboard only: project page, Topics row, board, "Add card" in the dialog, save; the card is in the topic and the
    row's count is one higher
  - in the dialog and on the edit page, change Project and back: the topic is chosen again; saving changes nothing
  - the same edit page for a card with `project: "@projects/acme"`: the topic is chosen and stays after a title edit
  - choose a project without topics: the Topic field is hidden
  - no horizontal scroll with 12 topics of 60 characters; axe finds nothing on the four pages, in Turkish and English
  - with JavaScript off, the board's topic buttons and the edit form work
- [ ] **Step 3: Run both:** `npm run build:app && node --test test/topic-forms.test.mjs test/topic-browser.test.mjs`.
  Expected: FAIL, the forms have no topic field.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run them again,** with `test/server-cards.test.mjs`, `test/server-projects.test.mjs`,
  `test/new-card-global-browser.test.mjs` and `test/project-form-browser.test.mjs`. Expected: PASS.
- [ ] **Step 6: Document** in both web interface docs: the Topics box, the board's topic buttons, the Topic choice and
  the project form.
- [ ] **Step 7: Run every check** in Global Constraints. Expected: all pass, except the six known keyboard cases of
  `check:app` at 375 px, which main has too.
- [ ] **Step 8: Commit:** `Topics: card and project forms`
