import { parseArgs } from 'node:util';
import { CairnError } from '../core/errors.mjs';
import { commands, suggestCommand } from './registry.mjs';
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

export function parse(argv) {
  try {
    const all = Object.assign({}, commonOptions, ...commands.map((command) => command.options));
    argv = fillOptional(argv, all);
    const { positionals, values: initial } = parseArgs({ args: argv, options: options(all), strict: true, allowPositionals: true });
    if (initial.help || positionals[0] === 'help') return {
      command: commands.find((item) => item.name === 'help'),
      args: positionals[0] === 'help' && (!initial.help || positionals.length > 1) ? positionals.slice(1) : positionals,
      opts: { json: initial.json, raw: initial.raw, data: initial.data },
    };
    const command = [...commands].sort((a, b) => b.name.split(' ').length - a.name.split(' ').length)
      .find((item) => item.name.split(' ').every((word, index) => positionals[index] === word));
    if (!command) {
      const suggestion = suggestCommand(positionals);
      throw usage('Unknown or missing command. Run `cairn help`', suggestion ? { suggestion } : {});
    }
    const { values, tokens } = parseArgs({ args: argv, options: options({ ...commonOptions, ...command.options }), strict: true, allowPositionals: true, tokens: true });
    const args = positionals.slice(command.name.split(' ').length);
    const required = command.args.filter((arg) => !arg.startsWith('[')).length;
    if (args.length < required || args.length > command.args.length) {
      const suggestion = args.length > command.args.length
        ? suggestCommand(positionals, { under: command.name })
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
    if (error.code?.startsWith('ERR_PARSE_ARGS')) throw usage('Invalid command options.');
    throw error;
  }
}
