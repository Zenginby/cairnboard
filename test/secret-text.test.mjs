import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { hideSecrets, secretText } from '../core/secret-text.mjs';

const mixed = 'wH4m2Vz9' + 'kQ7c5Lf8' + 'pR3n6Jt1' + 'sY0d2Bx5';
const letters = mixed + 'Ab9x';
const digest = createHash('sha256').update('fixture').digest('hex');

test('names known credential formats without returning any of their bytes', () => {
  const fineGrained = 'github' + '_pat_' + letters.slice(0, 22) + '_' + letters + mixed.slice(0, 23);
  const cases = [
    ['GitHub classic', 'ghp' + '_' + letters, 'github_token'],
    ['GitHub fine-grained', fineGrained, 'github_token'],
    ['OpenAI', 'sk' + '-proj-' + mixed + letters, 'openai_key'],
    ['Anthropic', 'sk' + '-ant-api03-' + letters.repeat(2) + mixed.slice(0, 23), 'anthropic_key'],
    ['AWS', 'AK' + 'IA' + 'A2BC3DE4FG5HI6JK', 'aws_key'],
    ['Google', 'AI' + 'za' + letters.slice(0, 35), 'google_key'],
    ['Slack', 'xo' + 'xb-' + '123456789012-123456789012-' + letters.slice(0, 24), 'slack_token'],
    ['Stripe secret', 'sk' + '_live_' + letters, 'stripe_key'],
    ['Stripe restricted', 'rk' + '_live_' + letters, 'stripe_key'],
    ['npm', 'np' + 'm_' + letters, 'npm_token'],
    ['private key', '-----BEGIN ' + `OPENSSH PRIVATE KEY-----\\n${mixed}`, 'private_key'],
    ['JWT', ['ey' + 'JhbGciOiJIUzI1NiJ9', 'ey' + 'JzdWIiOiJmaXh0dXJlIn0', mixed].join('.'), 'jwt'],
  ];
  for (const [name, value, target] of cases) {
    const result = secretText(`# Setup\r\n\`${value}\` \`${value}\`\r\n`);
    assert.equal(JSON.stringify(result).includes(value), false, name);
    assert.deepEqual(result, [{ line: 2, target }], name);
  }
});

test('finds random assignments and standalone tokens by line and kind', () => {
  const value = mixed.slice(0, 18);
  const result = secretText([
    `password: "${value}"   parola = '${value}'   TOKEN=${value}`,
    `"şifre": "${value}", "api key": "${value}"`,
    `secret=${value}`,
    `Value: ${mixed}`,
    `DB_PASSWORD=${value}`,
    `aws_secret_access_key = ${mixed.slice(0, 16)}/${mixed.slice(16)}+${letters.slice(-6)}`,
  ].join('\n'));
  assert.equal(JSON.stringify(result).includes(value), false);
  assert.equal(JSON.stringify(result).includes(mixed), false);
  assert.deepEqual(result, [
    { line: 1, target: 'password' }, { line: 1, target: 'token' },
    { line: 2, target: 'password' }, { line: 2, target: 'api_key' },
    { line: 3, target: 'secret' }, { line: 4, target: 'high_entropy_token' },
    { line: 5, target: 'password' }, { line: 6, target: 'secret' },
  ]);
});

test('ordinary board text and example settings stay quiet', () => {
  const cases = [
    ['long URL', `https://example.org/${mixed}/${mixed}?ref=${mixed}`],
    ['assigned URL', `token=https://example.org/${mixed}`],
    ['Markdown URL', `[reference](https://example.org/${'ghp' + '_' + letters})`],
    ['file paths', `token: ./reports/${mixed}.md path: C:\\reports\\${mixed}.md`],
    ['hex digest', `sha256:${digest}`],
    ['commit ids', `commit ${digest.slice(0, 40)} (${digest.slice(0, 7)})`],
    ['UUID', `token=${randomUUID()}`],
    ['id and revision', `c-abc123 n-${digest.slice(0, 16)} revision: ${digest.slice(0, 16)}`],
    ['integrity hash', `integrity=sha384-${mixed}+${mixed}=`],
    ['image URL', `![chart](data:image/png;base64,${mixed.repeat(100)})`],
    ['image data', `iVBORw0KGgo${mixed}==`],
    ['Turkish words', 'Çekoslovakyalılaştıramadıklarımızdanmışsınızcasına'],
    ['identifiers', 'createSettingsAndInitialize' + 'BoardV20261108 HTTP_REQUEST_TIMEOUT_MS_V2'],
    ['algorithm and class names', 'token: OAuth2Client password: Argon2idHash secret = PBKDF2WithHmacSHA256'],
    ['key header in a sentence', 'A block opens with `-----BEGIN ' + 'PRIVATE KEY-----` and its data.'],
    ['function call', 'const token = getAccessToken2()'],
    ['examples', 'password: xxxx token: <token> secret: your-key-here şifre: … parola: ***'],
    ['env references', 'password: $TOKEN token=${TOKEN} secret: process.env.X'],
    ['ordinary assignments', 'password: required token=enabled api_key: my-local-key'],
  ];
  for (const [name, line] of cases) assert.deepEqual(secretText(line), [], name);
});

test('a long line is bounded and preserves following line numbers', () => {
  const input = 'x'.repeat(2 ** 20) + `\ntoken=${mixed.slice(0, 18)}`;
  const result = secretText(input);
  assert.equal(JSON.stringify(result).includes(mixed.slice(0, 18)), false);
  assert.deepEqual(result, [{ line: 2, target: 'token' }]);
});

test('a private key block reports its opening and still checks nearby credentials', () => {
  const value = 'ghp' + '_' + letters;
  const result = secretText(['-----BEGIN ' + 'PRIVATE KEY-----', mixed.repeat(2), value,
    '-----END ' + 'PRIVATE KEY-----'].join('\n'));
  const output = JSON.stringify(result);
  assert.equal(output.includes(mixed) || output.includes(value), false);
  assert.deepEqual(result, [{ line: 1, target: 'private_key' }, { line: 3, target: 'github_token' }]);
});

test('hideSecrets replaces only the suspected text and every line of a key block', () => {
  const token = 'ghp' + '_' + letters;
  const lines = ['c-abc123 Move the deployment-credentials to the vault', `- Use ${token}, then reload`,
    '-----BEGIN ' + 'PRIVATE KEY-----', mixed.repeat(2), 'Ab3d==', '-----END ' + 'PRIVATE KEY-----',
    'After the block'];
  assert.equal(hideSecrets(lines.join('\n')), [lines[0], '- Use [hidden], then reload', '[hidden]', '[hidden]',
    '[hidden]', lines[5], lines[6]].join('\n'));
  assert.equal(hideSecrets(lines[0]), lines[0]);
});

test('key blocks with headers, long lines, indents or no end are hidden without touching the text after them', () => {
  const [begin, end] = ['-----BEGIN ' + 'PRIVATE KEY-----', '-----END ' + 'PRIVATE KEY-----'];
  const pgp = ['-----BEGIN ' + 'PGP PRIVATE KEY BLOCK-----', 'Version: GnuPG v2', '', `${mixed}/${mixed}`, '=aB3d',
    '-----END ' + 'PGP PRIVATE KEY BLOCK-----'];
  const hidden = (lines) => hideSecrets(lines.join('\n')).split('\n');
  assert.deepEqual(secretText(pgp.join('\n')), [{ line: 1, target: 'private_key' }]);
  assert.deepEqual(hidden(pgp), ['[hidden]', pgp[1], '', '[hidden]', '[hidden]', pgp[5]]);
  assert.deepEqual(hidden([begin, `${mixed}/`.repeat(40), end]), ['[hidden]', '[hidden]', end]);
  assert.deepEqual(hidden([`  ${begin}`, `  ${mixed}`, `  ${end}  # rotated`]),
    ['  [hidden]', '  [hidden]', `  ${end}  # rotated`]);
  assert.deepEqual(hidden([`> ${begin}`, `> ${mixed}`, `> ${end}`]), ['> [hidden]', '> [hidden]', `> ${end}`]);
  const aws = 'AK' + 'IA' + 'A2BC3DE4FG5HI6JK';
  const open = [begin, mixed, '', '## Notes', 'Deployment', aws];
  assert.deepEqual(hidden(open), ['[hidden]', '[hidden]', '', '## Notes', 'Deployment', '[hidden]']);
  assert.deepEqual(secretText(open.join('\n')), [{ line: 1, target: 'private_key' }, { line: 6, target: 'aws_key' }]);
  assert.deepEqual(secretText([begin, mixed, aws, end].join('\n')),
    [{ line: 1, target: 'private_key' }, { line: 3, target: 'aws_key' }]);
});
