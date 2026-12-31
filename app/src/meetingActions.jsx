import React, { useState } from 'react';
import { api } from './api.js';
import { ACTIONS, acceptInvite } from './participation.js';
import ConfirmDialog from './components/ConfirmDialog.jsx';
import HostDialog from './components/HostDialog.jsx';
import RescheduleModal from './components/RescheduleModal.jsx';
import EditMeeting from './components/EditMeeting.jsx';

// Button wording for each action from meetingState. One vocabulary everywhere (same words as RoomBot).
export const ACTION_LABELS = {
  accept: 'Accept',
  decline: 'Decline',
  confirm: "I'm using the room",
  release: 'Not needed: release room',
  extend: '+15 min',
  end: 'End now',
  handover: 'Make someone else host',
  leave: 'Leave meeting',
  join: 'Join online',
  reinvite: 'Invite again',
  reschedule: 'Reschedule',
  edit: 'Edit details',
  host: 'Make someone else host',
  cancel: 'Cancel meeting',
  series: 'Cancel whole series',
};
// Accepted attendees decline with clearer words.
export const labelFor = (action, state) => (action === 'decline' && state && state.mine && state.mine.response === 'ACCEPTED' && !state.isHost
  ? "Can't make it"
  : ACTION_LABELS[action]);
export const DANGER = new Set(['decline', 'release', 'end', 'leave', 'cancel', 'series']);

const DIRECT = {
  accept: (b) => acceptInvite(b),
  confirm: async (b) => {
    await api(`/bookings/${b.id}/confirm`, { method: 'POST' });
    return `Thanks! "${b.title}" is confirmed as in use.`;
  },
  extend: async (b) => {
    const r = await api(`/bookings/${b.id}/extend`, { method: 'POST' });
    return `"${b.title}" extended until ${r.end}.${r.warning ? ` ${r.warning}` : ''}`;
  },
};

/**
 * Runs meeting actions: instant ones straight away, risky ones after a confirmation, and the rest in
 * their dialogs. Returns [start(action, booking), dialogElement]. onDone(message) after success,
 * onError(message) if an instant action fails.
 */
export function useMeetingActions({ users, onDone, onError }) {
  const [open, setOpen] = useState(null); // { action, b }
  const close = () => setOpen(null);
  const finish = (msg) => { setOpen(null); onDone(msg); };

  async function start(action, b) {
    if (action === 'join') {
      window.open(b.meeting_link, '_blank', 'noopener');
      return;
    }
    if (DIRECT[action]) {
      try {
        onDone(await DIRECT[action](b));
      } catch (e) {
        onError(e.message);
      }
      return;
    }
    setOpen({ action, b });
  }

  let dialog = null;
  if (open) {
    const { action, b } = open;
    if (ACTIONS[action]) {
      const a = ACTIONS[action];
      dialog = (
        <ConfirmDialog title={a.title(b)} confirmLabel={a.label} danger={a.danger} onClose={close} onConfirm={async () => finish(await a.run(b))}>
          <p>{a.text(b)}</p>
        </ConfirmDialog>
      );
    } else if (action === 'host' || action === 'handover') {
      dialog = <HostDialog booking={b} leave={action === 'handover'} onClose={close} onDone={finish} />;
    } else if (action === 'reschedule') {
      dialog = <RescheduleModal booking={b} onClose={close} onDone={finish} />;
    } else if (action === 'edit' || action === 'reinvite') {
      dialog = <EditMeeting booking={b} users={users} onClose={() => finish('')} onSaved={finish} />;
    }
  }
  return [start, dialog];
}
