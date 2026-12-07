#!/usr/bin/env node
// Claude Code hook -> office page. Never blocks or fails the agent.
const OFFICE_URL = process.env.OFFICE_URL || 'http://localhost:4317';
const phase = process.argv[2]; // pre | post | subagent-stop | prompt | stop

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', async () => {
  try {
    const h = JSON.parse(raw || '{}');
    const ev = toEvent(phase, h);
    if (ev) {
      await fetch(`${OFFICE_URL}/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'claude-code', ...ev }),
        signal: AbortSignal.timeout(1000),
      });
    }
  } catch {
    /* office not running: ignore */
  }
  process.exit(0);
});

function toEvent(phase, h) {
  const isDelegation = h.tool_name === 'Task' || h.tool_name === 'Agent';
  const actor = h.agent_type || 'main';
  // a job the listener started for an agent (VIT_AGENT_JOB): the listener shows its start and end on that agent, not on the Source of Truth
  if (process.env.VIT_AGENT_JOB && (phase === 'prompt' || phase === 'stop')) return null;
  if (phase === 'prompt') return { type: 'status', agent: 'main', status: 'briefing', text: short(h.prompt) };
  if (phase === 'pre' && isDelegation)
    return {
      type: 'status',
      agent: h.tool_input?.subagent_type || 'general-purpose',
      status: 'briefing',
      text: short(h.tool_input?.description || h.tool_input?.prompt),
      from: actor,
    };
  if (phase === 'post' && isDelegation)
    return { type: 'status', agent: h.tool_input?.subagent_type || 'general-purpose', status: 'done', text: 'Reported back' };
  if (phase === 'pre') return { type: 'status', agent: actor, status: 'working', text: describeTool(h) };
  if (phase === 'subagent-stop') return { type: 'status', agent: h.agent_type || 'subagent', status: 'reporting', text: 'Finished, reporting back' };
  if (phase === 'stop') return { type: 'status', agent: 'main', status: 'idle', text: 'Waiting for the next request' };
  return null;
}

function describeTool(h) {
  const n = h.tool_name || '';
  const i = h.tool_input || {};
  if (n.startsWith('mcp__servicedesk__')) return `${n.replace('mcp__servicedesk__servicedesk_', '').replace(/_/g, ' ')} ${i.id || i.query || i.summary || ''}`.trim();
  if (n.startsWith('mcp__ms365__')) return `Microsoft 365: ${n.replace('mcp__ms365__', '')}`;
  if (n.startsWith('mcp__integrations__identity_')) return `Identity: ${n.replace('mcp__integrations__identity_', '').replace(/_/g, ' ')} ${i.email || ''}`.trim();
  return n;
}
function short(s) {
  s = String(s || '');
  return s.length > 140 ? s.slice(0, 137) + '...' : s;
}
