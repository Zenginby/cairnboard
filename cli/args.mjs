import { parseArgs } from 'node:util';
import { CairnError } from '../core/errors.mjs';
import { commandGroup, commandHelp, commands, suggestCommand, suggestOption } from './registry.mjs';
import { commonOptions, options } from './options.mjs';

const usage = (message, details = {}) => new CairnError('usage', message, details);

// A bare optional value reads as ''. Keep `--hooks agent install` and `agent --hooks install` working, as they
// did when --hooks took no value.
function fillOptional(argv, definitions) {
  const end = argv.indexOf('--');
  return argv.map((arg, index) => {
    const name = arg.startsWith('--') && (end === -1 || index < end) ? arg.slice(2) : '';
    const next = argv[index + 1];
    const optional = Object.hasOwn(definitions, name) && definitions[name].optionalValue;
    const beforeInstall = name === 'hooks' && ((next === 'agent' && argv[index + 2] === 'install')
      || (argv[index - 1] === 'agent' && next === 'install'));
    return optional && (beforeInstall || next === undefined || next.startsWith('-')) ? `--${name}=` : arg;
  });
}

const byLength = (a, b) => b.name.split(' ').length - a.name.split(' ').length;
const findCommand = (positionals) => [...commands].sort(byLength)
  .find((item) => item.name.split(' ').every((word, index) => positionals[index] === word));

// Names the option at fault. The strict parser's own message speaks of `--` and positionals, so it is not shown.
function optionError(argv, command, known) {
  const { tokens } = parseArgs({ args: argv, options: options(known), strict: false,
    allowPositionals: true, tokens: true });
  const help = command ? `Run \`cairn help ${command.name}\` for its options.` : 'Run `cairn help`.';
  for (const { name, rawName, value, inlineValue } of tokens.filter(({ kind }) => kind === 'option')) {
    if (!Object.hasOwn(known, name)) {
      const suggestion = suggestOption(name, Object.keys(known));
      return usage(`Unknown option ${rawName}${command ? ` for ${command.name}` : ''}.`,
        suggestion ? { suggestion: `--${suggestion}` } : { hint: help });
    }
    if (known[name].type === 'boolean' && value !== undefined) {
      return usage(`${rawName} takes no value.`, { hint: help });
    }
    // A lone `-` (stdin) and `--name=-5` are values; `--name --other` is not.
    if (known[name].type === 'string' && (value === undefined
      || (!inlineValue && value.length > 1 && value.startsWith('-')))) {
      return usage(`${rawName} needs a value.`,
        { hint: `A value that starts with \`-\` needs \`${rawName}=<value>\`.` });
    }
  }
  return usage('Invalid command options.', { hint: help });
}

function helpFor(args, { json, raw, data }) {
  return { command: commands.find((item) => item.name === 'help'), args,
    opts: { json, raw, data: typeof data === 'string' ? data : undefined } };
}

export function parse(argv) {
  const all = Object.assign({}, commonOptions, ...commands.map((item) => item.options));
  let command = null, known = all;
  try {
    argv = fillOptional(argv, all);
    // Only finds the command: options of the same name may take a value in one command and none in another
    // (`note add --code <path>`, `wiki lint --code`), so the strict pass below uses the command's own options.
    const { positionals, values: initial } = parseArgs({ args: argv, options: options(all), strict: false,
      allowPositionals: true });
    if (initial.help || positionals[0] === 'help') {
      return helpFor(positionals[0] === 'help' && (!initial.help || positionals.length > 1)
        ? positionals.slice(1) : positionals, initial);
    }
    command = findCommand(positionals);
    if (command) known = { ...commonOptions, ...command.options };
    // `cairn card` alone lists the card commands.
    if (!command && positionals.length === 1 && commandGroup(positionals[0]).length
      && Object.keys(initial).every((name) => ['json', 'compact', 'raw', 'data'].includes(name))) {
      return helpFor(positionals, initial);
    }
    if (!command && Object.keys(initial).some((name) => !Object.hasOwn(all, name))) throw optionError(argv, null, all);
    if (!command) throw usage('Unknown or missing command. Run `cairn help`', commandHelp(positionals));
    const { values, tokens, positionals: words } = parseArgs({ args: argv, options: options(known), strict: true,
      allowPositionals: true, tokens: true });
    if (values.help) return helpFor(words, values);
    const args = words.slice(command.name.split(' ').length);
    const required = command.args.filter((arg) => !arg.startsWith('[')).length;
    if (args.length < required || args.length > command.args.length) {
      const suggestion = args.length > command.args.length
        ? suggestCommand(words, { under: command.name })
        : null;
      const hasPositionalTitle = command.options.title && values.title === undefined
        && command.args.length === 0 && args.length > 0;
      const details = suggestion ? { suggestion }
        : hasPositionalTitle
          ? { hint: `Pass the title with --title <value>; ${command.name} does not accept positional arguments.` }
          : {};
      throw usage(`Invalid arguments for ${command.name}.`, details);
    }
    const maxBytes = values['max-bytes'] ?? '65536';
    if (!/^\d+$/u.test(maxBytes) || !Number.isSafeInteger(Number(maxBytes))) throw usage('Invalid --max-bytes.');
    if (values.body !== undefined && values.body !== '-') throw usage('--body accepts only -.');
    if (values.body !== undefined && values['body-file'] !== undefined) throw usage('Choose --body or --body-file.');
    if (values.pin && values.unpin) throw usage('Choose --pin or --unpin.');
    if (values.renew && values.steal) throw usage('Choose --renew or --steal.');
    if (command.name === 'journal add') values.entries = tokens
      .filter((token) => token.kind === 'option' && ['decision', 'discovery', 'pitfall', 'lesson', 'item'].includes(token.name))
      .map(({ name, value }) => ({ type: name === 'item' ? null : name, text: value }));
    return { command, args, opts: { ...values, 'max-bytes': Number(maxBytes), maxBytesSet: values['max-bytes'] !== undefined } };
  } catch (error) {
    if (error instanceof CairnError) throw error;
    if (error.code?.startsWith('ERR_PARSE_ARGS')) throw optionError(argv, command, known);
    throw error;
  }
}
