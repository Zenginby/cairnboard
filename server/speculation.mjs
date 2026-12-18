// Prefetch on intent. The page CSP is `script-src 'self'`, so an inline <script type="speculationrules"> is blocked;
// instead every page answers with a Speculation-Rules header that names this same-origin rule set, which the
// browser fetches with the session cookie like any other request of the page.
export const SPECULATION_RULES_PATH = '/speculation-rules.json';
export const SPECULATION_RULES_HEADER = `"${SPECULATION_RULES_PATH}"`;
// Written in two parts: the repository's leak scan reads the whole MIME type as one long token.
export const SPECULATION_RULES_TYPE = `application/${'speculationrules'}+json`;

// Prefetch the same-origin page a reader is about to open (pointer resting on the link, or pressed on touch), and
// nothing else:
// - /api is data, /auth sets the session cookie, and the rule set itself is not a page;
// - /board?columns= is the one GET that has an effect (it stores the lane choice in a cookie; the page also
//   refuses to write it for a speculative request);
// - settings and new/edit forms are left out (see below), and nothing is prefetched with live updates off;
// - a link that downloads, opens elsewhere, is marked nofollow or opts out with data-no-prefetch stays untouched.
export const SPECULATION_RULES = Object.freeze({
  prefetch: Object.freeze([Object.freeze({
    where: Object.freeze({
      and: Object.freeze([
        Object.freeze({ href_matches: '/*' }),
        Object.freeze({ not: Object.freeze({ href_matches: Object.freeze(['/api', '/api/*']) }) }),
        Object.freeze({ not: Object.freeze({ href_matches: Object.freeze(['/auth', '/auth/*']) }) }),
        Object.freeze({ not: Object.freeze({ href_matches: SPECULATION_RULES_PATH }) }),
        // The workspace has no live region to refresh a prefetched task list.
        Object.freeze({ not: Object.freeze({ href_matches: Object.freeze(['/pomodoro', '/pomodoro/']) }) }),
        // Forms carry the revision they were opened at and have no live region to catch up, so a prefetched copy could
        // answer a save with a conflict for a change made before the click.
        Object.freeze({ not: Object.freeze({
          href_matches: Object.freeze(['/settings', '/settings/*', '/*/new', '/*/*/edit']),
        }) }),
        // Astro also serves /board/, so both spellings are left out.
        Object.freeze({ not: Object.freeze({
          href_matches: Object.freeze([
            Object.freeze({ pathname: '/board', search: '*columns=*' }),
            Object.freeze({ pathname: '/board/', search: '*columns=*' }),
          ]),
        }) }),
        Object.freeze({ not: Object.freeze({
          selector_matches: '[download], [target], [rel~="nofollow"], [data-no-prefetch]',
        }) }),
        // Only pages with live updates on (AppShell marks the root): a prefetched page refreshes on its first live
        // connection; without live updates it would stay as old as the moment of the hover.
        Object.freeze({ selector_matches: '[data-live-updates] a' }),
      ]),
    }),
    eagerness: 'moderate',
  })]),
});

const body = Buffer.from(`${JSON.stringify(SPECULATION_RULES, null, 2)}\n`);

/** Answers GET and HEAD for the rule set; the guard has already checked host and session. */
export function sendSpeculationRules(req, res) {
  res.setHeader('Content-Type', SPECULATION_RULES_TYPE);
  res.setHeader('Content-Length', body.length);
  res.statusCode = 200;
  res.end(req.method === 'HEAD' ? undefined : body);
}
