// Senior IT's decision on a change request, shared by `npm run approve-change` and the test chat.
// It only records the decision on the ticket (and the ticket it came from); nothing is changed in any system.
// The ticket listener sees the decision and wakes the agent who raised the change.
export async function decideChange(sd, id, { by, reject = null }) {
  if (!by) throw new Error('Say who is deciding (by).');
  const t = await sd.getTicket(id);
  if (t.type !== 'change') throw new Error(`${id} isn't a change request.`);
  if (t.meta?.change?.decision) throw new Error(`${id} was already ${t.meta.change.decision} by ${t.meta.change.decided_by}.`);
  const at = new Date().toISOString();
  const updated = await sd.updateTicket(id, reject
    ? { approval_needed: false, status: 'closed', meta: { change: { ...(t.meta?.change || {}), decision: 'rejected', decided_by: by, decided_at: at, reason: reject } } }
    : { approval_needed: false, status: 'in_progress', meta: { change: { ...(t.meta?.change || {}), decision: 'approved', decided_by: by, decided_at: at } } });
  await sd.addComment(id, { body: reject ? `Rejected by ${by}: ${reject}` : `Approved by ${by}. Go ahead with the change as described, then resolve this ticket with what you did and how you checked it (or close it if it turned out not to be needed).`, visibility: 'internal', author: by });
  const from = t.meta?.change?.related_ticket;
  if (from) await Promise.resolve().then(() => sd.addComment(from, { body: `Change request ${id} ${reject ? `was rejected by ${by}: ${reject}` : `was approved by ${by}`}.`, visibility: 'internal', author: by })).catch(() => {});
  return updated;
}

// Change requests still waiting for senior IT.
export async function pendingChanges(sd) {
  return (await sd.search({ limit: 500 })).filter((t) => t.type === 'change' && t.approval_needed && !t.meta?.change?.decision && !['resolved', 'closed'].includes(t.status));
}
