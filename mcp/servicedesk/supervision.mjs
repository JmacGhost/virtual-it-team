// Which open tickets the Help Desk Lead should look at now, so a review only runs (and only costs) when it's useful.
// A ticket is due when it changed since the last finished review, or has since then been left too long:
// the same limits as the Lead's own instructions (claude-config/dot-claude/agents/help-desk-lead.md).
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const REVIEWED = ['new', 'triaged', 'in_progress', 'waiting_on_user', 'escalated'];
const NOT_REVIEWED = ['onboarding', 'offboarding', 'workflow', 'subtask', 'project', 'change', 'demo'];

export const isReviewed = (t) => !t.parent && REVIEWED.includes(t.status) && !NOT_REVIEWED.includes(t.type);

function addWorkingDays(ms, days) {
  let at = ms;
  while (days > 0) { at += DAY; if (![0, 6].includes(new Date(at).getUTCDay())) days--; }
  return at;
}

// When a ticket left alone since `updated` has waited too long. Escalated tickets are with a human: only the full review repeats them.
export function staleAt(status, updated) {
  if (status === 'new' || status === 'triaged') return updated + 30 * MIN;
  if (status === 'in_progress') return updated + 4 * HOUR;
  if (status === 'waiting_on_user') return addWorkingDays(updated, 3);
  return Infinity;
}

// reviewedAt / fullAt: when the last review, and the last full review, finished (ms; 0 = never).
// startedAt: when that last review started, so a ticket that reaches its limit during a review isn't missed.
// Returns { full, tickets }: nothing to do when tickets is empty.
export function reviewDue(all, { reviewedAt = 0, startedAt = reviewedAt, fullAt = 0, fullEveryMs = DAY, now = Date.now() } = {}) {
  const open = all.filter(isReviewed);
  if (!reviewedAt || (fullEveryMs > 0 && now - fullAt >= fullEveryMs)) return { full: true, tickets: open };
  return {
    full: false,
    tickets: open.filter((t) => {
      const updated = Date.parse(t.updated_at);
      if (!Number.isFinite(updated) || updated > reviewedAt) return true;
      const stale = staleAt(t.status, updated);
      return stale <= now && stale > startedAt; // passed its limit since the last review, so it's raised once
    }),
  };
}
