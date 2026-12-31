// Shared participation rules and wording, used by My bookings, the grid pop-up and the host dialog,
// so every screen agrees on who can do what and says it the same way.
import { api } from './api.js';
import { prettyDate } from './time.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export const personState = (p) => {
  if (p.role === 'ORGANIZER') return 'host';
  if (p.left_at) return `left ${p.left_at}`;
  return p.response === 'INVITED' ? 'invited' : 'accepted';
};

export const myPart = (b, me) => b.participants.find((p) => p.email === me.email) || null;

// People who can take over as host: in the meeting, not the host, and haven't left.
export const handoverCandidates = (b) => b.participants.filter((p) => p.role !== 'ORGANIZER' && !p.left_at);

// "Are you using the room?" is for the host or people who accepted, and only while they're still there.
export const canConfirmUsage = (b, me) => {
  const p = myPart(b, me);
  return Boolean(p && !p.left_at && (p.role === 'ORGANIZER' || p.response === 'ACCEPTED'));
};

export const cohostNames = (b) => (b.cohosts || []).map((e) => (b.participants.find((p) => p.email === e) || {}).name || e);

// Confirmation dialogs: title, button label, explanation, and the call that runs on confirm.
export const ACTIONS = {
  release: {
    title: (b) => `Release ${b.room_name} for "${b.title}"?`,
    label: 'Release room',
    danger: true,
    text: (b) => `The meeting won't take place here, so ${b.room_name} becomes free for others (${b.start}–${b.end} IST). Everyone in the meeting is told.`,
    run: async (b) => {
      await api(`/bookings/${b.id}`, { method: 'DELETE' });
      return `${b.room_name} released. It's free ${b.start}–${b.end} IST.`;
    },
  },
  end: {
    title: (b) => `End "${b.title}" now?`,
    label: 'End now',
    danger: true,
    text: (b) => `The meeting is recorded as ending now and ${b.room_name} becomes free for others straight away.`,
    run: async (b) => {
      const r = await api(`/bookings/${b.id}/end`, { method: 'POST' });
      return `"${b.title}" ended at ${r.ended_at} IST. ${b.room_name} is free now.`;
    },
  },
  cancel: {
    title: (b) => `Cancel "${b.title}"?`,
    label: 'Cancel meeting',
    danger: true,
    text: (b) => `${b.room_name} on ${prettyDate(b.date)}, ${b.start}–${b.end} IST becomes free for others to book. Everyone in the meeting is told on Cliq and by email.`,
    run: async (b) => {
      await api(`/bookings/${b.id}`, { method: 'DELETE' });
      return `"${b.title}" cancelled. ${b.room_name} is free ${b.start}–${b.end} IST.`;
    },
  },
  series: {
    title: (b) => `Cancel every upcoming "${b.title}"?`,
    label: 'Cancel whole series',
    danger: true,
    text: () => 'All upcoming dates of this repeating meeting are cancelled and their slots freed. Past dates stay in reports.',
    run: async (b) => {
      const r = await api(`/bookings/${b.id}?scope=series`, { method: 'DELETE' });
      return `Cancelled ${plural(r.cancelled, 'upcoming date', 'upcoming dates')} of "${b.title}". The slots are free.`;
    },
  },
  decline: {
    title: (b) => `Decline "${b.title}"?`,
    label: 'Decline',
    danger: true,
    text: (b) => `${b.organizer_name} is told you won't join. Your time is freed and this meeting won't count in your reports.`,
    run: async (b) => {
      await api(`/bookings/${b.id}/respond`, { method: 'POST', body: { response: 'DECLINED' } });
      return `You declined "${b.title}". ${b.organizer_name} has been told.`;
    },
  },
  leave: {
    title: (b) => `Leave "${b.title}" now?`,
    label: 'Leave meeting',
    danger: false,
    text: (b) => `Your time stops now and you're free to book something else. The meeting continues for the others, and ${b.organizer_name} is told.`,
    run: async (b) => {
      const r = await api(`/bookings/${b.id}/leave`, { method: 'POST' });
      return `You left "${b.title}" at ${r.left_at} IST. Your time stops there.`;
    },
  },
};

export async function acceptInvite(b) {
  await api(`/bookings/${b.id}/respond`, { method: 'POST', body: { response: 'ACCEPTED' } });
  return `You're in: "${b.title}", ${prettyDate(b.date)} ${b.start}–${b.end} IST.`;
}
