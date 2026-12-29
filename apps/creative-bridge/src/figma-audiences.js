// The list, the browser handoff and the final review must agree on which
// Audiences can actually answer. Never send roster data to the plugin.
export const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export const allowed = row => ['owner', 'admin', 'member', 'team_member'].includes(row?.currentMemberRole);
export function reviewMembers(row) {
  const members = (row.minds ?? []).filter(mind => uuid(mind.id) && mind.readyToChat === true);
  if (members.length < row.mindCount / 2 || new Set(members.map(m => m.id)).size !== members.length) return [];
  return members;
}

export async function figmaAudiences(upstream, headers, offset = 0) {
  const audiences = [];
  // Public results and Audiences still being built can occupy entire pages.
  do {
    const { data, pagination } = await upstream('/api/v1/audiences?limit=100&offset=' + offset, { headers });
    for (const row of data.filter(allowed)) {
      const { id, name, mindCount, updatedAt } = row;
      audiences.push({ id, name, mindCount, updatedAt, ready: reviewMembers(row).length > 0 });
    }
    offset = data.length && offset + data.length < pagination.total ? offset + data.length : null;
  } while (offset !== null && !audiences.some(row => row.ready));
  return { audiences, next: offset };
}
