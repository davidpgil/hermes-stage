/** Off-main-thread feed reads so a large state.db cannot stall the Ink frame. */
import { parentPort } from 'node:worker_threads';
import { readWorkerMarks, readDelegatedProfiles, countNamedRunning } from './kanban-mirror.mjs';
import { readDelegations, readDelegationHistory, readWorkerExecutions } from './profile-feed.mjs';
import { readCronJobs } from './cron-watch.mjs';

parentPort.on('message', (msg) => {
  const { kanbanDb = '', profiles = [] } = msg || {};
  const result = {
    workerMarks: {}, leaves: {}, history: {}, workers: {}, delegated: {}, cron: {},
    namedRunning: 0, error: '',
  };
  try {
    result.workerMarks = readWorkerMarks(kanbanDb);
    result.delegated = readDelegatedProfiles(kanbanDb);
    result.namedRunning = countNamedRunning(kanbanDb);
    for (const p of profiles) {
      if (!p || !p.path) continue;
      const stateDb = `${p.path}/state.db`;
      const deleg = readDelegations(stateDb);
      if (deleg.active) result.leaves[p.name] = deleg.leaves;
      const history = readDelegationHistory(stateDb, 20);
      if (history.length) result.history[p.name] = history;
      const executions = readWorkerExecutions(stateDb, 20);
      if (executions.length) result.workers[p.name] = executions;
      const jobs = readCronJobs(p.path);
      if (jobs.length) result.cron[p.name] = jobs.map((job) => {
        const sched = job.schedule && typeof job.schedule === 'object' ? job.schedule : {};
        return {
          id: String(job.id || ''),
          name: String(job.name || ''),
          schedule: String(sched.display || sched.expr || job.schedule_display || ''),
          schedule_kind: String(sched.kind || ''),
          next_run_at: String(job.next_run_at || ''),
          enabled: job.enabled !== false,
          state: String(job.state || ''),
          prompt: String(job.prompt || '').slice(0, 2000),
        };
      });
    }
  } catch (e) {
    result.error = String(e && e.message || e);
  }
  parentPort.postMessage(result);
});
