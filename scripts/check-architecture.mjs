import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Allowed target layers for relative imports from each layer (node: built-ins and npm packages are always allowed).
export const LAYER_RULES = Object.freeze({
  // Domain and storage logic stays independent of CLI, HTTP server, and UI layers.
  core: Object.freeze(['core']),
  // Commands drive core directly and stay decoupled from the web server except for listed exceptions.
  cli: Object.freeze(['cli', 'core']),
  // HTTP handlers call core directly without depending on UI, CLI, or build output except for listed exceptions.
  server: Object.freeze(['server', 'core']),
  // Astro pages and client scripts render data supplied via locals without importing backend layers.
  src: Object.freeze(['src']),
});

// Exact file-pair exceptions for existing cross-layer imports; stale entries fail the check.
export const IMPORT_EXCEPTIONS = Object.freeze([
  Object.freeze({
    from: 'cli/registry.mjs',
    to: 'server/open-browser.mjs',
    reason: 'cairn open launches the running web interface login URL in the browser.',
  }),
  Object.freeze({
    from: 'cli/registry.mjs',
    to: 'server/session.mjs',
    reason: 'cairn open builds a signed login URL using the server session key.',
  }),
  Object.freeze({
    from: 'cli/registry.mjs',
    to: 'server/state.mjs',
    reason: 'cairn open reads the running server state and checks its PID.',
  }),
  Object.freeze({
    from: 'server/api.mjs',
    to: 'cli/output.mjs',
    reason: 'Read API responses reuse the CLI JSON ok/error envelope helpers.',
  }),
  Object.freeze({
    from: 'server/api.mjs',
    to: 'cli/views.mjs',
    reason: 'Board and entity API routes reuse the CLI boardView and showView builders.',
  }),
  Object.freeze({
    from: 'server/app.mjs',
    to: 'src/i18n/index.mjs',
    reason: 'Fallback 404/500 HTML pages translate their title and lang attribute via shared i18n.',
  }),
  Object.freeze({
    from: 'server/notes.mjs',
    to: 'cli/views.mjs',
    reason: 'Note write guards reuse agentProject to keep agent-owned notes file-edited.',
  }),
  Object.freeze({
    from: 'server/read.mjs',
    to: 'cli/output.mjs',
    reason: 'Read view loader wraps page responses with the CLI okEnvelope helper.',
  }),
  Object.freeze({
    from: 'server/read.mjs',
    to: 'cli/views.mjs',
    reason: 'Page data loaders reuse CLI home, board, show, project, and agent view builders.',
  }),
  Object.freeze({
    from: 'server/read.mjs',
    to: 'src/i18n/index.mjs',
    reason: 'notesResult() uses uiLanguage() to sort owner note folder topics, titles, and project chips by locale.',
  }),
  Object.freeze({
    from: 'server/settings.mjs',
    to: 'cli/registry.mjs',
    reason: 'Settings renders installed agent skills from the same command list as post-update.',
  }),
  Object.freeze({
    from: 'server/settings.mjs',
    to: 'src/i18n/index.mjs',
    reason: 'Saving the language setting updates the active UI language via useLanguage.',
  }),
  Object.freeze({
    from: 'server/start.mjs',
    to: 'dist/app/server/entry.mjs',
    reason: 'Server startup loads the built Astro SSR entry handler at runtime.',
  }),
  Object.freeze({
    from: 'server/start.mjs',
    to: 'src/i18n/index.mjs',
    reason: 'Server startup initializes the active UI language from the data directory config.',
  }),
  Object.freeze({
    from: 'server/writes.mjs',
    to: 'src/i18n/index.mjs',
    reason: 'Write error HTML pages translate titles, messages, and back links via shared i18n.',
  }),
  Object.freeze({
    from: 'src/components/ProjectLinks.astro',
    to: 'core/project-links.mjs',
    reason: 'Pure link-scheme check filters project links before rendering anchors.',
  }),
  Object.freeze({
    from: 'src/components/BoardColumns.astro',
    to: 'core/claim.mjs',
    reason: 'Pure claim-lease rule marks cards whose claim ended with the same tolerance as the claim check.',
  }),
  Object.freeze({
    from: 'src/pages/cards/[id].astro',
    to: 'server/card-controls.mjs',
    reason: 'Pure HTML transform wires rendered acceptance checkboxes to card check forms.',
  }),
  Object.freeze({
    from: 'src/pages/notes/[id].astro',
    to: 'core/rules.mjs',
    reason: 'Pure RULE_NAMES allowlist validates the ?warning query parameter before translating it.',
  }),
]);

// Core files permitted to read process.env; stale entries fail the check.
export const CORE_ENV_EXCEPTIONS = Object.freeze([
  Object.freeze({
    file: 'core/agent.mjs',
    reason: 'Default HOME/USERPROFILE and env arguments for checkAgents and hookStatus; callers can override them.',
  }),
  Object.freeze({
    file: 'core/context.mjs',
    reason: 'Default env parameter on openContext for data/state lookup and test crash hooks; callers can override it.',
  }),
  Object.freeze({
    file: 'core/dates.mjs',
    reason: 'dayOf reads TZ so Intl.DateTimeFormat honors runtime timezone overrides.',
  }),
  Object.freeze({
    file: 'core/fsx.mjs',
    reason: 'Guards CAIRN_TEST_NO_FSYNC behind NODE_TEST_CONTEXT so test workers can skip fsync safely.',
  }),
  Object.freeze({
    file: 'core/roots.mjs',
    reason: 'Default env parameter on stateDir, findDataDir, and initDataDir; callers can override it.',
  }),
]);

const EXTENSIONS = new Set(['.mjs', '.js', '.ts', '.astro']);
const REGEX_BEFORE_KEYWORDS = new Set([
  'return', 'case', 'throw', 'in', 'instanceof', 'of', 'typeof', 'void',
  'delete', 'yield', 'await', 'new', 'else', 'do', 'export', 'default',
]);
const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

const isIdentStart = (ch) => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
const isIdentPart = (ch) => isIdentStart(ch) || (ch >= '0' && ch <= '9');
const isDigit = (ch) => ch >= '0' && ch <= '9';

function countNewlines(text, end) {
  let count = 0;
  for (let i = 0; i < end; i++) {
    if (text[i] === '\n') count++;
  }
  return count;
}

// Extracts the frontmatter and <script> blocks of an .astro file with their 1-based starting line numbers.
function extractAstroBlocks(source) {
  const text = source.startsWith('\uFEFF') ? source.slice(1) : source;
  const blocks = [];
  let bodyStart = 0;
  const open = /^---[ \t]*\r?\n/u.exec(text);
  if (open) {
    const rest = text.slice(open[0].length);
    const close = /(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/u.exec(rest);
    if (close) {
      blocks.push({ code: rest.slice(0, close.index), startLine: 2 });
      bodyStart = open[0].length + close.index + close[0].length;
    }
  }
  // Mask HTML comments with spaces (preserving newlines) so commented-out <script> tags are skipped.
  const template = text.slice(bodyStart).replace(/<!--[\s\S]*?-->/gu, (m) => m.replace(/[^\n]/gu, ' '));
  for (const match of template.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/giu)) {
    const tagEnd = match[0].indexOf('>') + 1;
    const offset = bodyStart + match.index + tagEnd;
    blocks.push({ code: match[1], startLine: countNewlines(text, offset) + 1 });
  }
  return blocks;
}

// Small JS/TS tokenizer that skips comments, string/template bodies, and regex literals while keeping
// identifiers, strings, templates (including ${...} expressions), punctuation, and 1-based line numbers.
function tokenize(source, startLine = 1) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = startLine;
  let braceDepth = 0;
  const templateStack = [];
  const parenStack = [];
  let lastClosedControlParen = false;

  const advanceLine = (ch) => {
    if (ch === '\n') line++;
    else if (ch === '\r' && source[i + 1] !== '\n') line++;
  };

  const scanTemplateChunk = (chunkStart, chunkStartLine, kindIfClosed, kindIfExpr) => {
    let value = '';
    while (i < len) {
      const ch = source[i];
      if (ch === '\\') {
        if (i + 1 < len) {
          advanceLine(source[i + 1]);
          value += source[i + 1];
          i += 2;
        } else {
          i++;
        }
        continue;
      }
      if (ch === '`') {
        i++;
        tokens.push({ type: kindIfClosed, value, line: chunkStartLine, start: chunkStart, end: i });
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        tokens.push({ type: kindIfExpr, value, line: chunkStartLine, start: chunkStart, end: i });
        braceDepth++;
        templateStack.push(braceDepth);
        return;
      }
      advanceLine(ch);
      value += ch;
      i++;
    }
    tokens.push({ type: kindIfClosed, value, line: chunkStartLine, start: chunkStart, end: i });
  };

  const canStartRegex = () => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.type === 'template_head' || prev.type === 'template_middle') return true;
    if (prev.type === 'ident') {
      const prev2 = tokens[tokens.length - 2];
      if (prev2?.type === 'punct' && (prev2.value === '.' || prev2.value === '?.')) return false;
      return REGEX_BEFORE_KEYWORDS.has(prev.value);
    }
    if (prev.type === 'punct') {
      if (prev.value === ')') return lastClosedControlParen;
      return prev.value !== ']' && prev.value !== '++' && prev.value !== '--';
    }
    return false;
  };

  // Optional hashbang at file start.
  if (source.startsWith('#!')) {
    while (i < len && source[i] !== '\n') i++;
  }

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      advanceLine(ch);
      i++;
      continue;
    }
    // Single-line comment.
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i++;
      continue;
    }
    // Multi-line comment.
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        advanceLine(source[i]);
        i++;
      }
      i = Math.min(len, i + 2);
      continue;
    }
    // Regex literal (must be distinguished from division so quotes inside regexes are not parsed as strings).
    if (ch === '/' && canStartRegex()) {
      const start = i;
      const startTokLine = line;
      i++;
      let inClass = false;
      while (i < len) {
        const c = source[i];
        if (c === '\\') {
          if (i + 1 < len && source[i + 1] !== '\n' && source[i + 1] !== '\r') i += 2;
          else i++;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i++;
          while (i < len && isIdentStart(source[i])) i++;
          break;
        } else if (c === '\n' || c === '\r') {
          break;
        }
        i++;
      }
      tokens.push({ type: 'regex', value: source.slice(start, i), line: startTokLine, start, end: i });
      lastClosedControlParen = false;
      continue;
    }
    // String literal.
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const start = i;
      const startTokLine = line;
      i++;
      let value = '';
      while (i < len) {
        const c = source[i];
        if (c === '\\') {
          if (i + 1 < len) {
            advanceLine(source[i + 1]);
            value += source[i + 1];
            i += 2;
          } else {
            i++;
          }
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === '\n' || c === '\r') break;
        value += c;
        i++;
      }
      tokens.push({ type: 'string', value, line: startTokLine, start, end: i });
      lastClosedControlParen = false;
      continue;
    }
    // Template literal.
    if (ch === '`') {
      const start = i;
      const startTokLine = line;
      i++;
      scanTemplateChunk(start, startTokLine, 'template', 'template_head');
      lastClosedControlParen = false;
      continue;
    }
    // Identifier or keyword.
    if (isIdentStart(ch)) {
      const start = i;
      const startTokLine = line;
      i++;
      while (i < len && isIdentPart(source[i])) i++;
      tokens.push({ type: 'ident', value: source.slice(start, i), line: startTokLine, start, end: i });
      lastClosedControlParen = false;
      continue;
    }
    // Number literal.
    if (isDigit(ch)) {
      const start = i;
      const startTokLine = line;
      i++;
      while (i < len && (isIdentPart(source[i]) || source[i] === '.')) i++;
      tokens.push({ type: 'number', value: source.slice(start, i), line: startTokLine, start, end: i });
      lastClosedControlParen = false;
      continue;
    }
    // Braces (with template interpolation exit).
    if (ch === '{') {
      braceDepth++;
      tokens.push({ type: 'punct', value: '{', line, start: i, end: i + 1 });
      i++;
      lastClosedControlParen = false;
      continue;
    }
    if (ch === '}') {
      if (templateStack.length && braceDepth === templateStack[templateStack.length - 1]) {
        templateStack.pop();
        braceDepth--;
        const start = i;
        const startTokLine = line;
        i++;
        scanTemplateChunk(start, startTokLine, 'template_tail', 'template_middle');
        lastClosedControlParen = false;
        continue;
      }
      braceDepth = Math.max(0, braceDepth - 1);
      tokens.push({ type: 'punct', value: '}', line, start: i, end: i + 1 });
      i++;
      lastClosedControlParen = false;
      continue;
    }
    // Parentheses (track control-statement headers for regex disambiguation).
    if (ch === '(') {
      const prev = tokens[tokens.length - 1];
      const prev2 = tokens[tokens.length - 2];
      const isControl = (prev?.type === 'ident' && CONTROL_PAREN_KEYWORDS.has(prev.value))
        || (prev?.type === 'ident' && prev.value === 'await' && prev2?.type === 'ident' && prev2.value === 'for');
      parenStack.push(isControl);
      tokens.push({ type: 'punct', value: '(', line, start: i, end: i + 1 });
      i++;
      lastClosedControlParen = false;
      continue;
    }
    if (ch === ')') {
      lastClosedControlParen = parenStack.pop() ?? false;
      tokens.push({ type: 'punct', value: ')', line, start: i, end: i + 1 });
      i++;
      continue;
    }
    // Multi-char punctuation relevant to parsing or regex disambiguation.
    if (source.slice(i, i + 3) === '...') {
      tokens.push({ type: 'punct', value: '...', line, start: i, end: i + 3 });
      i += 3;
      lastClosedControlParen = false;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === '++' || two === '--' || two === '=>' || (two === '?.' && !isDigit(source[i + 2] ?? ''))) {
      tokens.push({ type: 'punct', value: two, line, start: i, end: i + 2 });
      i += 2;
      lastClosedControlParen = false;
      continue;
    }
    tokens.push({ type: 'punct', value: ch, line, start: i, end: i + 1 });
    i++;
    lastClosedControlParen = false;
  }
  return tokens;
}

function scanCode(code, startLine, checkEnv) {
  const tokens = tokenize(code, startLine);
  const imports = [];
  const envLines = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type !== 'ident') continue;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    const isMemberAccess = prev?.type === 'punct' && (prev.value === '.' || prev.value === '?.');
    if (isMemberAccess) continue;

    // Guardrail for accidental process.env reads in core, not a security boundary against intentional evasion.
    if (checkEnv && tok.value === 'process') {
      const n2 = tokens[i + 2];
      const n3 = tokens[i + 3];
      const n4 = tokens[i + 4];
      const dotEnv = next?.type === 'punct' && (next.value === '.' || next.value === '?.')
        && n2?.type === 'ident' && n2.value === 'env';
      const bracketEnv = next?.type === 'punct' && next.value === '['
        && n2?.type === 'string' && n2.value === 'env' && n3?.type === 'punct' && n3.value === ']';
      const optBracketEnv = next?.type === 'punct' && next.value === '?.'
        && n2?.type === 'punct' && n2.value === '[' && n3?.type === 'string' && n3.value === 'env'
        && n4?.type === 'punct' && n4.value === ']';
      if ((dotEnv || bracketEnv || optBracketEnv) && envLines[envLines.length - 1] !== tok.line) {
        envLines.push(tok.line);
      }
      continue;
    }

    if (tok.value === 'import') {
      if (!next || (next.type === 'punct' && (next.value === '.' || next.value === ':'))) continue;
      // Dynamic import(...).
      if (next.type === 'punct' && next.value === '(') {
        let depth = 1;
        let j = i + 2;
        let firstArgEndIdx = -1;
        while (j < tokens.length && depth > 0) {
          const t = tokens[j];
          if (t.type === 'punct' && t.value === '(') depth++;
          else if (t.type === 'punct' && t.value === ')') depth--;
          else if (t.type === 'punct' && t.value === ',' && depth === 1 && firstArgEndIdx === -1) firstArgEndIdx = j;
          if (depth > 0) j++;
        }
        const closeIdx = j;
        const argEnd = firstArgEndIdx === -1 ? closeIdx : firstArgEndIdx;
        const firstArg = tokens.slice(i + 2, argEnd);
        const isLiteral = firstArg.length === 1 && (firstArg[0].type === 'string' || firstArg[0].type === 'template');
        // Method / object shorthand definitions (`class L { import(src) {} }`, `{ import(src) {} }`) place `{`
        // directly after `)` with a non-literal parameter list; a dynamic import() expression cannot do that.
        const afterClose = depth === 0 ? tokens[closeIdx + 1] : null;
        if (!isLiteral && afterClose?.type === 'punct' && afterClose.value === '{') continue;
        if (isLiteral) {
          imports.push({ kind: 'dynamic', specifier: firstArg[0].value, line: tok.line });
        } else {
          const endPos = argEnd < tokens.length ? tokens[argEnd].start : code.length;
          const raw = code.slice(next.end, endPos).trim().replace(/\s+/gu, ' ') || '()';
          imports.push({ kind: 'dynamic-non-literal', specifier: raw, line: tok.line });
        }
        continue;
      }
      // Side-effect import 'specifier'.
      if (next.type === 'string') {
        imports.push({ kind: 'static', specifier: next.value, line: tok.line });
        continue;
      }
      // Static import ... from 'specifier'.
      let depth = 0;
      for (let j = i + 1; j < tokens.length; j++) {
        const t = tokens[j];
        if (t.type === 'punct' && t.value === '{') { depth++; continue; }
        if (t.type === 'punct' && t.value === '}') {
          depth--;
          if (depth < 0) break;
          continue;
        }
        if (depth === 0) {
          if (t.type === 'ident' && t.value === 'from' && tokens[j + 1]?.type === 'string') {
            imports.push({ kind: 'static', specifier: tokens[j + 1].value, line: tok.line });
            break;
          }
          if (t.type === 'punct' && (t.value === ';' || t.value === '(' || t.value === '=')) break;
        }
      }
      continue;
    }

    if (tok.value === 'require' && next?.type === 'punct' && next.value === '(') {
      const arg = tokens[i + 2];
      const close = tokens[i + 3];
      if ((arg?.type === 'string' || arg?.type === 'template') && close?.type === 'punct' && close.value === ')') {
        imports.push({ kind: 'static', specifier: arg.value, line: tok.line });
      }
      continue;
    }

    if (tok.value === 'export') {
      if (!next || (next.type === 'punct' && next.value === ':')) continue;
      let j = i + 1;
      if (tokens[j]?.type === 'ident' && tokens[j].value === 'type') j++;
      if (tokens[j]?.type === 'punct' && tokens[j].value === '*') {
        j++;
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'as') j += 2;
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
          imports.push({ kind: 'export', specifier: tokens[j + 1].value, line: tok.line });
        }
      } else if (tokens[j]?.type === 'punct' && tokens[j].value === '{') {
        let depth = 1;
        j++;
        while (j < tokens.length && depth > 0) {
          if (tokens[j].type === 'punct' && tokens[j].value === '{') depth++;
          else if (tokens[j].type === 'punct' && tokens[j].value === '}') depth--;
          j++;
        }
        if (tokens[j]?.type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
          imports.push({ kind: 'export', specifier: tokens[j + 1].value, line: tok.line });
        }
      }
    }
  }
  return { imports, envLines };
}

function walkLayer(root, layer) {
  const files = [];
  const visit = (relDir) => {
    let entries;
    try {
      entries = readdirSync(join(root, relDir), { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relPath = posix.join(relDir, entry.name);
      if (entry.isDirectory()) visit(relPath);
      else if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) files.push(relPath);
    }
  };
  visit(layer);
  return files;
}

function isRootRelativeSpecifier(specifier) {
  return specifier.startsWith('/') && !specifier.startsWith('//');
}

function isLocalSpecifier(specifier) {
  return specifier === '.' || specifier === '..'
    || specifier.startsWith('./') || specifier.startsWith('../')
    || isRootRelativeSpecifier(specifier);
}

function resolveImportPath(fromFile, specifier) {
  const clean = specifier.split(/[?#]/u, 1)[0];
  if (isRootRelativeSpecifier(clean)) return posix.normalize(clean.slice(1));
  return posix.normalize(posix.join(posix.dirname(fromFile), clean));
}

export const formatViolation = (v) => `${v.file}:${v.line}: ${v.rule} ${v.specifier}`;

export function checkArchitecture({
  root = REPO_ROOT,
  rules = LAYER_RULES,
  exceptions = IMPORT_EXCEPTIONS,
  envExceptions = CORE_ENV_EXCEPTIONS,
} = {}) {
  const layers = Object.keys(rules);
  const violations = [];
  const matchedExceptions = new Set();
  const matchedEnvExceptions = new Set();
  let filesScanned = 0;
  let importsChecked = 0;

  for (const layer of layers) {
    const allowedTargets = new Set(rules[layer]);
    for (const file of walkLayer(root, layer)) {
      filesScanned++;
      const source = readFileSync(join(root, file), 'utf8');
      const blocks = extname(file) === '.astro'
        ? extractAstroBlocks(source)
        : [{ code: source, startLine: 1 }];
      const checkEnv = layer === 'core';

      for (const block of blocks) {
        const { imports, envLines } = scanCode(block.code, block.startLine, checkEnv);
        for (const item of imports) {
          importsChecked++;
          if (item.kind === 'dynamic-non-literal') {
            violations.push({ file, line: item.line, rule: 'dynamic-import-non-literal', specifier: item.specifier });
            continue;
          }
          if (!isLocalSpecifier(item.specifier)) continue;
          const resolved = resolveImportPath(file, item.specifier);
          const targetLayer = resolved.includes('/') ? resolved.split('/', 1)[0] : resolved;
          if (allowedTargets.has(targetLayer)) continue;
          const exceptionIndex = exceptions.findIndex((entry) => entry.from === file && entry.to === resolved);
          if (exceptionIndex !== -1) {
            matchedExceptions.add(exceptionIndex);
            continue;
          }
          violations.push({
            file,
            line: item.line,
            rule: `layer-import (${layer} -> ${targetLayer})`,
            specifier: item.specifier,
          });
        }
        for (const envLine of envLines) {
          const envIndex = envExceptions.findIndex((entry) => entry.file === file);
          if (envIndex !== -1) {
            matchedEnvExceptions.add(envIndex);
            continue;
          }
          violations.push({ file, line: envLine, rule: 'core-process-env', specifier: 'process.env' });
        }
      }
    }
  }

  for (const [index, entry] of exceptions.entries()) {
    if (!matchedExceptions.has(index)) {
      violations.push({ file: entry.from, line: 0, rule: 'stale-exception', specifier: entry.to });
    }
  }
  for (const [index, entry] of envExceptions.entries()) {
    if (!matchedEnvExceptions.has(index)) {
      violations.push({ file: entry.file, line: 0, rule: 'stale-env-exception', specifier: 'process.env' });
    }
  }

  return { filesScanned, importsChecked, violations };
}

function main() {
  const { filesScanned, importsChecked, violations } = checkArchitecture();
  if (violations.length) {
    for (const violation of violations) console.error(formatViolation(violation));
    return 1;
  }
  console.log(`architecture: clean (${filesScanned} files scanned, ${importsChecked} imports checked)`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`architecture: ${error.message}`);
    process.exitCode = 1;
  }
}
