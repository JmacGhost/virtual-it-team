// Writes remote session activity on the ticket as an internal comment (local service desk or Jira).
import { createLocalBackend } from '../servicedesk/backends/local.mjs';
import { createJiraBackend } from '../servicedesk/backends/jira.mjs';

export function ticketLog({ env = process.env, dataDir, kbDir, sd = null }) {
  const desk = sd || (env.SERVICEDESK_BACKEND === 'jira' ? createJiraBackend(env, { dataDir, kbDir }) : createLocalBackend({ dataDir, kbDir }));
  return (ticket, body) => {
    if (!ticket) return;
    Promise.resolve().then(() => desk.addComment(ticket, { body, visibility: 'internal', author: 'remote-support' }))
      .catch((e) => console.error(`device helper: could not log on ${ticket}: ${e.message}`));
  };
}
