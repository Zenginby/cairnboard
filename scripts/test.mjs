import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';

// Node starts one test file per core, less one. Many files start their own browser or server, so on a machine
// with many cores that overloads it. Small machines, such as the CI runners, keep Node's own number.
const MAX_FILES = 6;
const files = Math.min(MAX_FILES, Math.max(1, availableParallelism() - 1));

// Node ignores options after the file pattern, so extra arguments go before it:
// `npm test -- --test-concurrency=12` overrides the limit.
const child = spawn(process.execPath, ['--import', './test/support/test-mode.mjs', '--test',
  `--test-concurrency=${files}`, ...process.argv.slice(2), 'test/**/*.test.mjs'], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
