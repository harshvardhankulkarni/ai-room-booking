import React, { useEffect, useState } from 'react';
import Modal from './Modal.jsx';
import PeoplePicker from './PeoplePicker.jsx';
import ClientPicker from './ClientPicker.jsx';
import OnlineMeeting from './OnlineMeeting.jsx';
import BookedDetails from './BookedDetails.jsx';
import { api } from '../api.js';
import {
  todayIST, shiftDate, fromMin, toMin, durationLabel, prettyDate, nowISTParts,
} from '../time.js';
import {
  lengthChoices, freeStartsFor, suggestedTitle, upcomingOnly, roomsFor, PURPOSE_CHOICES, titleFor, whyLater,
} from '../bookFlow.js';

const STEPS = ['Who & how long', 'When', 'Details'];
const dayWord = (date) => {
  const today = todayIST();
  if (date === today) return 'Today';
  if (date === shiftDate(today, 1)) return 'Tomorrow';
  return prettyDate(date).slice(0, 11);
};
const endOf = (start, duration) => fromMin(toMin(start) + duration);

/**
 * One booking flow for every entry point: 1 who & how long → 2 when (times when the room AND the people
 * are free) → 3 details. Opened from a free time (`initial.room` + `initial.start`), it checks that time
 * first and goes straight to details when it's free, or to step 2 with the reason when it isn't.
 */
export default function BookFlow({
  me, users, initial = {}, onClose, onBooked,
}) {
  const startAt = initial.room && initial.start !== undefined;
  const [step, setStep] = useState(startAt ? 0 : 1); // 0 = checking the time it was opened on
  const [people, setPeople] = useState([]);
  const [duration, setDuration] = useState(initial.duration || 30);
  const [date, setDate] = useState(initial.date || todayIST());
  const [data, setData] = useState(initial.data && initial.data.date === (initial.date || todayIST()) ? initial.data : null);
  const [best, setBest] = useState(null); // suggested times for room + people
  const [pick, setPick] = useState(null); // { room_id, room_name, date, start, end }
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [meetingType, setMeetingType] = useState('INTERNAL');
  const [clientName, setClientName] = useState('');
  const [crmAccount, setCrmAccount] = useState(null);
  const [purpose, setPurpose] = useState('');
  const [repeat, setRepeat] = useState('NONE');
  const [repeatCount, setRepeatCount] = useState(4);
  const [online, setOnline] = useState({
    mode: 'NONE', link: '', cohosts: [], guests: [],
  });
  const [busy, setBusy] = useState(false);
  const [booked, setBooked] = useState(null);
  const [seriesResult, setSeriesResult] = useState(null);

  const maxPeople = data ? data.max_people : 10;
  const headcount = people.length + 1;
  const fitting = data ? roomsFor(data.rooms, headcount) : [];
  const lengths = data ? lengthChoices(data.min_duration, data.max_duration) : [15, 30, 45, 60, 90, 120];
  const [chip, setChip] = useState('');
  const shownTitle = titleFor({
    touched: titleTouched, typed: title, suggested: suggestedTitle(people, users), chip,
  });

  // The day's rooms and bookings.
  useEffect(() => {
    if (data && data.date === date) return undefined;
    let live = true;
    setData(null);
    api(`/availability?date=${date}`).then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [date]); // eslint-disable-line react-hooks/exhaustive-deps

  // Step 2: the best times for the room AND everyone invited, from the server.
  useEffect(() => {
    if (step !== 2) return undefined;
    let live = true;
    setBest(null);
    const q = new URLSearchParams({
      date, duration_minutes: duration, participants: people.join(','), days: 1, limit: 6,
    });
    api(`/availability/check?${q}`)
      .then((r) => live && setBest(upcomingOnly(r.suggestions || [], nowISTParts())))
      .catch((e) => { if (live) { setBest([]); setError(e.message); } });
    return () => { live = false; };
  }, [step, date, duration, people.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  // Is this exact room and time free for me and the people invited? Free → details; taken → step 2.
  async function choose(roomId, roomName, day, start, len = duration) {
    setError('');
    setNotice('');
    const q = new URLSearchParams({
      room_id: roomId, date: day, start, duration_minutes: len, participants: people.join(','),
    });
    try {
      const r = await api(`/availability/check?${q}`);
      if (r.available) {
        setPick({
          room_id: String(roomId), room_name: roomName, date: day, start, end: endOf(start, len),
        });
        setStep(3);
        return;
      }
      setNotice(`${r.conflict ? r.conflict.message : 'That time is not free'}. Pick another time.`);
      if (day !== date) setDate(day);
      setStep(2);
    } catch (e) {
      setError(e.message);
      setStep(2);
    }
  }

  // Opened on a free time (grid cell, "Book from 17:30"): check it before showing the form.
  useEffect(() => {
    if (step !== 0) return;
    choose(initial.room.id, initial.room.name, date, typeof initial.start === 'number' ? fromMin(initial.start) : initial.start);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    const body = {
      room_id: pick.room_id,
      date: pick.date,
      start: pick.start,
      duration_minutes: toMin(pick.end) - toMin(pick.start),
      title: shownTitle.trim(),
      meeting_type: meetingType,
      client_name: meetingType === 'CLIENT' ? clientName : '',
      crm_account_id: meetingType === 'CLIENT' && crmAccount ? crmAccount.id : '',
      online_mode: online.mode,
      meeting_link: online.mode === 'EXISTING' ? online.link.trim() : '',
      cohosts: online.mode === 'ZOHO' ? online.cohosts.filter((x) => people.includes(x)) : [],
      guests: online.mode === 'ZOHO' ? online.guests : [],
      purpose,
      participants: people,
    };
    try {
      if (repeat !== 'NONE') {
        const res = await api('/bookings/series', { method: 'POST', body: { ...body, repeat: { frequency: repeat, count: repeatCount } } });
        if (res.skipped.length) setSeriesResult(res);
        else onBooked(`Booked all ${res.created.length} repeating meetings. Everyone is notified.`);
        return;
      }
      setBooked(await api('/bookings', { method: 'POST', body }));
    } catch (err) {
      if (err.data && err.data.skipped) {
        setSeriesResult(err.data);
      } else if (err.status === 409) {
        // Taken in the meantime: back to "when", with the reason and fresh options.
        setNotice(`${err.message}. Pick another time.`);
        setPick(null);
        setStep(2);
      } else {
        setError(err.message);
      }
    } finally {
      setBusy(false);
    }
  }

  if (booked) return <BookedDetails booking={booked} users={users} onDone={() => onBooked('Room booked. Everyone is notified.')} />;
  if (seriesResult) {
    const created = seriesResult.created || [];
    return (
      <Modal variant="drawer" title="Repeating meeting" onClose={() => (created.length ? onBooked(`Booked ${created.length} repeating meetings.`) : setSeriesResult(null))}>
        <div className="form">
          <p className={created.length ? 'success' : 'error'}>
            {created.length ? `Booked ${created.length} of ${created.length + seriesResult.skipped.length} dates.` : 'None of the dates could be booked.'}
          </p>
          {created.length > 0 && <p className="small">Booked: {created.map((b) => prettyDate(b.date).slice(0, 11)).join(', ')}</p>}
          <ul className="skipped">
            {seriesResult.skipped.map((x) => (
              <li key={x.date}>
                <b>{prettyDate(x.date).slice(0, 11)}</b>: {x.reason}
                {x.suggestions && x.suggestions.length > 0 && <span className="muted small"> Free instead: {x.suggestions.map((g) => `${g.room_name} ${g.start}–${g.end}`).join(', ')}</span>}
              </li>
            ))}
          </ul>
          <div className="actions">
            {!created.length && <button type="button" className="secondary" onClick={() => setSeriesResult(null)}>Back</button>}
            {created.length > 0 && <button type="button" className="primary" onClick={() => onBooked(`Booked ${created.length} repeating meetings.`)}>Done</button>}
          </div>
        </div>
      </Modal>
    );
  }

  const stepper = step > 0 && (
    <ol className="steps" aria-label="Booking steps">
      {STEPS.map((s, i) => (
        <li key={s} className={i + 1 === step ? 'on' : i + 1 < step ? 'done' : ''} aria-current={i + 1 === step ? 'step' : undefined}>{s}</li>
      ))}
    </ol>
  );

  if (step === 0) {
    return <Modal title="Book a room" onClose={onClose} variant="drawer"><p className="muted" role="status">Checking that time…</p></Modal>;
  }

  if (step === 1) {
    return (
      <Modal title="Book a room" onClose={onClose} variant="drawer">
        {stepper}
        <div className="form">
          <div className="label-row">
            <span>Who's coming?</span>
            <span className={headcount > maxPeople ? 'count over' : 'count'}>{headcount === 1 ? 'Just you' : `${headcount} people with you`}</span>
          </div>
          <PeoplePicker users={users} value={people} onChange={setPeople} exclude={me.email} maxCoPartners={maxPeople - 1} />
          <p className="muted small">Add colleagues to invite them. You're counted as the host.</p>
          <fieldset className="chips-field">
            <legend>How long?</legend>
            <div className="choice-chips">
              {lengths.map((d) => (
                <button key={d} type="button" className={d === duration ? 'pill active' : 'pill'} aria-pressed={d === duration} onClick={() => setDuration(d)}>
                  {durationLabel(d)}
                </button>
              ))}
            </div>
          </fieldset>
          {data && !fitting.length && <p className="error">No room fits {headcount} people. The biggest holds {Math.max(...data.rooms.map((r) => r.max_people))}.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
            <button type="button" className="primary" disabled={!lengths.includes(duration) || (data && !fitting.length)} onClick={() => setStep(2)}>Find times</button>
          </div>
        </div>
      </Modal>
    );
  }

  if (step === 2) {
    const today = todayIST();
    return (
      <Modal title="Book a room" onClose={onClose} variant="drawer">
        {stepper}
        <div className="form">
          <p className="flow-summary">{durationLabel(duration)}, {headcount === 1 ? 'just you' : `${headcount} people`}. <button type="button" className="link" onClick={() => setStep(1)}>Change</button></p>
          <fieldset className="chips-field">
            <legend>Day</legend>
            <div className="choice-chips">
              {[today, shiftDate(today, 1)].map((d) => (
                <button key={d} type="button" className={d === date ? 'pill active' : 'pill'} aria-pressed={d === date} onClick={() => setDate(d)}>{dayWord(d)}</button>
              ))}
              <input type="date" aria-label="Another day" value={date} min={today} max={shiftDate(today, 90)} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </div>
          </fieldset>
          {notice && <p className="warn" role="alert">{notice}</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <section aria-labelledby="best-h">
            <h3 id="best-h" className="flow-h">{headcount === 1 ? 'Free times' : 'Times that suit everyone'}</h3>
            {!best && <p className="muted" role="status">Finding times…</p>}
            {best && !best.length && <p className="muted">{data && data.closed ? `${data.closed}: the office is closed.` : 'Nothing fits on this day. Try another day or a shorter meeting.'}</p>}
            {best && best.length > 0 && data && data.date === date && whyLater(best, data, fitting, duration) && <p className="muted small">{whyLater(best, data, fitting, duration)}</p>}
            {best && best.length > 0 && (
              <ul className="time-options">
                {best.map((s) => (
                  <li key={`${s.room_id}-${s.date}-${s.start}`}>
                    <button type="button" className="time-option" onClick={() => choose(s.room_id, s.room_name, s.date, s.start, toMin(s.end) - toMin(s.start))}>
                      <strong>{s.start}–{s.end}</strong>
                      <span>{s.room_name}{s.date !== date ? `, ${dayWord(s.date)}` : ''}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {data && !data.closed && fitting.length > 0 && (
            <details className="all-times">
              <summary>All free times by room</summary>
              {fitting.map((r) => {
                const starts = freeStartsFor(data, r.id, duration);
                return (
                  <div key={r.id} className="room-times">
                    <h4>{r.name} <span className="muted small">up to {r.max_people}</span></h4>
                    {starts.length
                      ? <div className="choice-chips">{starts.map((st) => <button key={st} type="button" className="pill" onClick={() => choose(r.id, r.name, date, st)}>{st}</button>)}</div>
                      : <p className="muted small">No free {durationLabel(duration)} slot on this day.</p>}
                  </div>
                );
              })}
            </details>
          )}
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setStep(1)}>Back</button>
          </div>
        </div>
      </Modal>
    );
  }

  const missing = [
    !shownTitle.trim() && 'meeting title',
    meetingType === 'CLIENT' && !clientName.trim() && 'client name',
    !purpose.trim() && 'purpose',
    online.mode === 'EXISTING' && !/^https:\/\/\S+$/i.test(online.link.trim()) && 'meeting link (https://…)',
  ].filter(Boolean);

  return (
    <Modal title="Book a room" onClose={onClose} variant="drawer">
      {stepper}
      <form onSubmit={submit} className="form">
        <div className="flow-pick">
          <div>
            <strong>{pick.room_name}</strong>
            <span>{dayWord(pick.date)}, {pick.start}–{pick.end} IST · {headcount === 1 ? 'just you' : `${headcount} people`}</span>
          </div>
          <div className="flow-pick-links">
            <button type="button" className="link" onClick={() => setStep(2)}>Change time</button>
            <button type="button" className="link" onClick={() => setStep(1)}>Change people</button>
          </div>
        </div>
        <label>
          Meeting title
          <input type="text" value={shownTitle} maxLength={120} required onChange={(e) => { setTitle(e.target.value); setTitleTouched(true); }} placeholder="e.g. Weekly sales review" />
        </label>
        <fieldset className="segmented">
          <legend>Meeting with</legend>
          <label className={meetingType === 'INTERNAL' ? 'on' : ''}>
            <input type="radio" name="mtype" value="INTERNAL" checked={meetingType === 'INTERNAL'} onChange={() => setMeetingType('INTERNAL')} />
            Internal team
          </label>
          <label className={meetingType === 'CLIENT' ? 'on' : ''}>
            <input type="radio" name="mtype" value="CLIENT" checked={meetingType === 'CLIENT'} onChange={() => setMeetingType('CLIENT')} />
            Client
          </label>
        </fieldset>
        {meetingType === 'CLIENT' && (
          <label>
            Client
            <ClientPicker value={clientName} account={crmAccount} onChange={(name, account) => { setClientName(name); setCrmAccount(account); }} />
          </label>
        )}
        <div className="choice-chips" role="group" aria-label="Quick purposes">
          {PURPOSE_CHOICES.map((c) => (
            <button key={c} type="button" className={`pill${chip === c ? ' active' : ''}`} aria-pressed={chip === c} onClick={() => { setChip(c); if (c !== 'Other') setPurpose(c); }}>{c}</button>
          ))}
        </div>
        <label>
          Purpose
          <textarea value={purpose} maxLength={500} rows={2} required onChange={(e) => setPurpose(e.target.value)} placeholder={meetingType === 'CLIENT' ? 'e.g. Product demo and pricing discussion' : 'e.g. Sprint planning'} />
        </label>
        <details className="more-options">
          <summary>More options: repeat, online meeting</summary>
          <div className="row options">
            <label>
              Repeat
              <select value={repeat} onChange={(e) => setRepeat(e.target.value)}>
                <option value="NONE">Does not repeat</option>
                <option value="WEEKLY">Every week</option>
                <option value="DAILY">Every working day</option>
              </select>
            </label>
            {repeat !== 'NONE' && (
              <label>
                Times
                <select value={repeatCount} onChange={(e) => setRepeatCount(Number(e.target.value))}>
                  {Array.from({ length: ((data && data.max_series) || 12) - 1 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            )}
          </div>
          <OnlineMeeting value={online} onChange={setOnline} people={people} users={users} />
        </details>
        {error && <p className="error" role="alert">{error}</p>}
        {missing.length > 0 && <p className="muted small">To book, fill in: {missing.join(', ')}.</p>}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || missing.length > 0}>
            {busy ? 'Booking…' : `Book ${pick.room_name} ${pick.start}–${pick.end}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}
