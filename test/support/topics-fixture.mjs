export const PLAN = `# Orbit plan

Read this first.

## Rules

Keep it short.

## Launch

Why we launch.

- [ ] **ORB-1 · Book the pad** — *3 May*
  Ask the harbour office.
  - [x] Call
  - [ ] Pay
- [~] ORB-2 · Fuel order
- [x] ORB-3 · Name the **crew
  and** backup
- [-] Paint the hull
- A plain remark
- [1] A numbered source

Text between jobs.

- [ ] ORB-1 · Same code again

> - [ ] Quoted job

\`\`\`text
- [ ] Job in code
\`\`\`

### Ground team

- c-abc123 · ORB-7 · Hire a cook
- [?] Check the radio

## Parts

### Ground team

- [x] Order bolts

  Loose paragraph.

## Archive

- [x] Old job
- [X] Older job
`;

export function bigPlan() {
  return Array.from({ length: 20 }, (_, index) => {
    const jobs = Array.from({ length: 30 }, (_, job) =>
      `- [ ] TOP-${index * 30 + job + 1} · ${'Plan the next launch. '.repeat(16)}`);
    return `## Topic ${index + 1}\n\n${jobs.join('\n')}`;
  }).join('\n\n');
}
