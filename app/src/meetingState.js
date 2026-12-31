// What a meeting is doing right now for one person, and which actions they can take, in priority
// order (the first is the "one right action"). Home, the meeting sheet and Meetings all use this,
// so every screen offers the same things. Rules mirror the API's; the API still enforces them.
//   phase: off (cancelled/released) | past | live | upcoming
//   actions: accept, decline, confirm, release, extend, end, handover, leave, join,
//            reinvite, reschedule, edit, host, cancel, series
const ASK_BEFORE_MIN = 15; // "Are you using the room?" opens 15 minutes before the start

const toMin = (hhmm) => Number(String(hhmm).slice(0, 2)) * 60 + Number(String(hhmm).slice(3, 5));

// How many upcoming meetings are waiting for my answer (the badge on "Meetings").
export function inviteCount(list, me, now) {
  if (!list || !now) return 0;
  return list.filter((b) => meetingState(b, me, now).invited).length;
}

export function meetingState(b, me, now) {
  const isHost = b.organizer_email === me.email;
  const canManage = isHost || Boolean(me.isAdmin);
  const mine = (b.participants || []).find((p) => p.email === me.email) || null;
  const base = { isHost, canManage, mine, invited: false };
  if (b.status !== 'CONFIRMED') return { ...base, phase: 'off', actions: [], primary: null };

  const today = now && now.date === b.date;
  const past = !now || b.date < now.date || (today && toMin(b.end) <= now.minutes);
  if (past) return { ...base, phase: 'past', actions: [], primary: null };
  const live = today && toMin(b.start) <= now.minutes;
  const phase = live ? 'live' : 'upcoming';

  if (mine && mine.left_at) return { ...base, phase, actions: [], primary: null };
  const attending = Boolean(mine) && (isHost || mine.response === 'ACCEPTED');
  const invited = !isHost && Boolean(mine) && mine.response === 'INVITED';
  const askUsage = !b.checked_in && (live || (today && now.minutes >= toMin(b.start) - ASK_BEFORE_MIN));
  const othersToHost = (b.participants || []).some((p) => p.role !== 'ORGANIZER' && !p.left_at);

  const actions = [];
  if (!live && invited) actions.push('accept', 'decline');
  if (askUsage && attending) actions.push('confirm');
  if (askUsage && canManage) actions.push('release');
  if (live && b.checked_in && canManage) {
    actions.push('extend', 'end');
    if (isHost && othersToHost) actions.push('handover');
  }
  if (live && !isHost && mine) actions.push('leave');
  if (b.meeting_link && (attending || invited)) actions.push('join');
  if (!live && canManage) {
    if ((b.declined || []).length) actions.push('reinvite');
    actions.push('reschedule', 'edit');
    if (othersToHost) actions.push('host');
    actions.push('cancel');
    if (b.series_id) actions.push('series');
  }
  if (!live && !isHost && mine && mine.response === 'ACCEPTED') actions.push('decline');

  return {
    ...base, phase, invited, actions, primary: actions[0] || null,
  };
}

// A short, relative line for a meeting that hasn't started ("Tomorrow", "In 6 days"); the exact date is on the When row.
export function upcomingLabel(b, now) {
  if (b.date === now.date) {
    const mins = toMin(b.start) - now.minutes;
    return mins <= 60 ? `Starts in ${mins} min` : 'Today';
  }
  const days = Math.round((Date.parse(`${b.date}T00:00:00Z`) - Date.parse(`${now.date}T00:00:00Z`)) / 86400000);
  return days === 1 ? 'Tomorrow' : `In ${days} days`;
}
