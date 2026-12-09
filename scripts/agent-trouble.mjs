// Why an agent could not work, from what it printed when it stopped: the AI's usage limit, its sign-in, or the AI being busy.
// In those cases nothing is wrong with the job, so the listener keeps it and tries again later.

// Claude Code says this on every run in a container. It is harmless: the listener passes the allowed tools itself.
const NOISE = /^Ignoring \d+ permissions\.allow entr/i;
export const said = (text) => String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !NOISE.test(l));

const KINDS = [
  ['limit', /limit reached|(hit|reached|exceeded) your [\w\s-]{0,30}limit|usage limit|rate.?limit|credit balance|insufficient_quota|(error|status|code|answered)\W{0,5}429\b/i],
  ['signin', /please run \/login|not logged in|(invalid|incorrect)[ _](x-)?api.?key|authentication_error|oauth token|(error|status|code|answered)\W{0,5}401\b/i],
  ['busy', /overloaded|API Error: 5\d\d|\banswered 5\d\d\b|api error.*(connection|timed? ?out)|connection error|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed/i],
];

export function agentTrouble(output) {
  const text = said(output).join('\n').slice(-1000);
  const kind = KINDS.find(([, re]) => re.test(text))?.[0];
  if (!kind) return null;
  const resets = kind === 'limit' && text.match(/\bresets?\s+(?:at\s+)?([^\n|·∙.]{2,50})/i)?.[1].trim();
  const person = {
    limit: `The IT team has reached its AI usage limit, so it can't answer right now.${resets ? ` It resets ${resets}.` : ''} Please try again later.`,
    signin: 'The IT team can\'t sign in to its AI right now, so it can\'t answer. Someone in IT needs to renew the sign-in.',
    busy: 'The AI behind the IT team isn\'t reachable right now. Please try again in a few minutes.',
  }[kind];
  return { kind, person, short: { limit: `AI usage limit reached${resets ? `, resets ${resets}` : ''}`, signin: 'the AI sign-in needs renewing', busy: 'the AI isn\'t reachable' }[kind] };
}
