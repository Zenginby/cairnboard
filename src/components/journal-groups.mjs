// Keep file order inside each project, and use each project's first job to order the groups.
export function journalGroups(jobs) {
  const byProject = new Map();
  const loose = { project: null, jobs: [] };
  for (const job of jobs) {
    if (!job.project) { loose.jobs.push(job); continue; }
    const id = job.project.id;
    if (!byProject.has(id)) byProject.set(id, { project: job.project, jobs: [] });
    byProject.get(id).jobs.push(job);
  }
  const groups = [...byProject.values()];
  if (loose.jobs.length) groups.push(loose);
  return groups;
}
