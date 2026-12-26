/** Off-main-thread feed reads so a large state.db cannot stall the Ink frame. */
import { parentPort } from 'node:worker_threads';
import { readWorkerMarks, readDelegatedProfiles, countNamedRunning } from './kanban-mirror.mjs';
import { readDelegations, readDelegationHistory, readWorkerExecutions } from './profile-feed.mjs';

parentPort.on('message', (msg) => {
  const { kanbanDb = '', profiles = [] } = msg || {};
  const result = {
    workerMarks: {}, leaves: {}, history: {}, workers: {}, delegated: {},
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
    }
  } catch (e) {
    result.error = String(e && e.message || e);
  }
  parentPort.postMessage(result);
});
