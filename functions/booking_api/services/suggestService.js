/**
 * Slot checking + "next best slot" suggestions. One engine shared by the web app, the Cliq bot
 * and (later) the MCP server, so every client gets the same answer for "is it free? if not, what then?".
 */
const cfg = require('../lib/config');
const { badRequest } = require('../lib/errors');
const { selectAll } = require('../lib/db');
const {
  toMinutes, fromMinutes, isValidDate, nowIST, normalizeStamp, addMinutes,
} = require('../lib/time');
const { validateBookingTime, normalizeParticipants } = require('../lib/validate');
const { listRooms } = require('./roomService');
const policy = require('../lib/policy');

const ROOM_SWITCH_PENALTY = 60; // a different room "costs" like moving 1 hour
// Tie-break for equal scores: same room later > another room > same room earlier.
const tieRank = (c) => (c.otherRoom ? 1 : c.later ? 0 : 2);
const overlaps = (list, s, e) => list.some(([bs, be]) => bs < e && be > s);

function dayLabel(day, requestedDay) {
  if (day === requestedDay) return '';
  const tomorrow = addMinutes(`${requestedDay} 00:00:00`, 24 * 60).slice(0, 10);
  if (day === tomorrow) return 'next day';
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC',
  });
}

function describe(c, req) {
  const parts = [];
  const day = dayLabel(c.date, req.date);
  if (day) parts.push(day);
  if (req.roomId && String(c.room_id) !== String(req.roomId)) parts.push(c.room_name);
  if (!day) {
    const diff = c.startMin - req.prefMin;
    if (diff === 0) parts.push('same time');
    else if (req.startGiven) parts.push(`${Math.abs(diff)} min ${diff > 0 ? 'later' : 'earlier'}`);
  } else if (req.startGiven && c.startMin === req.prefMin) {
    parts.push('same time');
  }
  return parts.join(', ') || 'earliest free slot';
}

/**
 * Pure ranking over in-memory busy data.
 * busyRoom: Map("roomId|date" → [[startMin, endMin]]), busyPerson: Map("email|date" → [[s, e]]).
 * Returns up to `limit` options, varied across rooms/days, best first.
 */
function rankSlots({
  rooms, days, busyRoom, busyPerson, request, now, limit = 3,
}) {
  const slot = cfg.SLOT_MINUTES;
  const officeStart = toMinutes(cfg.OFFICE_START);
  const officeEnd = toMinutes(cfg.OFFICE_END);
  const { duration, people } = request;
  const candidates = [];

  days.forEach((day, dayIndex) => {
    const openFrom = day === now.date ? Math.floor(now.minutes / slot) * slot : officeStart;
    for (const room of rooms) {
      if (room.max_people < people.length) continue;
      const roomBusy = busyRoom.get(`${room.id}|${day}`) || [];
      for (let s = Math.max(officeStart, openFrom); s + duration <= officeEnd; s += slot) {
        const e = s + duration;
        if (overlaps(roomBusy, s, e)) continue;
        if (people.some((p) => overlaps(busyPerson.get(`${p}|${day}`) || [], s, e))) continue;
        const otherRoom = request.roomId && String(room.id) !== String(request.roomId);
        candidates.push({
          room_id: room.id,
          room_name: room.name,
          date: day,
          start: fromMinutes(s),
          end: fromMinutes(e),
          startMin: s,
          otherRoom: Boolean(otherRoom),
          later: s >= request.prefMin,
          score: dayIndex * 24 * 60 + Math.abs(s - request.prefMin) + (otherRoom ? ROOM_SWITCH_PENALTY : 0),
        });
      }
    }
  });
  const order = (a, b) => a.score - b.score || tieRank(a) - tieRank(b) || a.startMin - b.startMin;
  candidates.sort(order);

  // Prefer variety (one per room+day, earlier/later) before filling with the next best.
  const picked = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = `${c.room_id}|${c.date}|${c.startMin >= request.prefMin ? 'after' : 'before'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(c);
    if (picked.length === limit) break;
  }
  for (const c of candidates) {
    if (picked.length >= limit) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked
    .sort(order)
    .map((c) => ({
      room_id: c.room_id, room_name: c.room_name, date: c.date, start: c.start, end: c.end, label: describe(c, request),
    }));
}

async function loadBusy(app, fromDate, toDate, people) {
  const range = `start_time >= '${fromDate} 00:00:00' AND start_time <= '${toDate} 23:59:59'`;
  const [bookings, parts] = await Promise.all([
    selectAll(app, 'Bookings', range),
    people.length ? selectAll(app, 'BookingParticipants', `status = 'CONFIRMED' AND ${range}`) : [],
  ]);
  const push = (map, key, b) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push([toMinutes(normalizeStamp(b.start_time).slice(11, 16)), toMinutes(normalizeStamp(b.end_time).slice(11, 16))]);
  };
  const busyRoom = new Map();
  for (const b of bookings) {
    if (b.status === 'CONFIRMED' || b.status === 'PENDING') push(busyRoom, `${b.room_id}|${normalizeStamp(b.start_time).slice(0, 10)}`, b);
  }
  const busyPerson = new Map();
  for (const p of parts) {
    if (people.includes(p.user_email)) push(busyPerson, `${p.user_email}|${normalizeStamp(p.start_time).slice(0, 10)}`, p);
  }
  return { busyRoom, busyPerson, bookings };
}

/**
 * Check one request and suggest alternatives.
 * query: { room_id?, date, start?, duration_minutes, participants? (array or comma list), limit? }
 * → { available, requested, conflict?, suggestions }
 */
async function check(app, user, query) {
  const date = query.date;
  if (!isValidDate(date)) throw badRequest('Invalid date');
  const duration = Number(query.duration_minutes || 60);
  const startGiven = Boolean(query.start);
  const now = nowIST();
  const officeStart = toMinutes(cfg.OFFICE_START);
  if (startGiven) {
    validateBookingTime({ date, start: query.start, duration_minutes: duration }, now);
  } else {
    // "Any time that day": only the date and duration need to be valid.
    if (date < now.date) throw badRequest('Cannot book a time in the past');
    if (!Number.isInteger(duration) || duration % cfg.SLOT_MINUTES || duration < cfg.MIN_DURATION || duration > cfg.MAX_DURATION) {
      throw badRequest(`Duration must be ${cfg.MIN_DURATION}–${cfg.MAX_DURATION} minutes in ${cfg.SLOT_MINUTES}-minute steps`);
    }
  }

  const list = Array.isArray(query.participants)
    ? query.participants
    : String(query.participants || '').split(',').filter(Boolean);
  const people = [user.email, ...normalizeParticipants(list, user.email)];
  const rooms = (await listRooms(app)).filter((r) => r.is_active);
  if (query.room_id && !rooms.some((r) => String(r.id) === String(query.room_id))) throw badRequest('Room not found');

  const horizon = Math.min(Number(query.days || cfg.SUGGEST_DAYS), cfg.MAX_ADVANCE_DAYS);
  const lastDay = addMinutes(`${date} 00:00:00`, horizon * 24 * 60).slice(0, 10);
  const closed = await policy.closedReason(app, date);
  const days = await policy.workingDays(app, date, lastDay); // weekends + holidays skipped
  const { busyRoom, busyPerson, bookings } = await loadBusy(app, date, lastDay, people);

  const startMin = startGiven ? toMinutes(query.start) : null;
  const prefMin = startGiven ? startMin : Math.max(officeStart, date === now.date ? Math.floor(now.minutes / cfg.SLOT_MINUTES) * cfg.SLOT_MINUTES : officeStart);
  const request = {
    roomId: query.room_id || null, date, duration, people, prefMin, startGiven,
  };

  let available = false;
  let conflict = null;
  if (closed) {
    conflict = { type: 'closed', message: closed };
  } else if (startGiven && query.room_id) {
    const e = startMin + duration;
    const room = rooms.find((r) => String(r.id) === String(query.room_id));
    const holder = bookings.find((b) => String(b.room_id) === String(room.id) && b.status === 'CONFIRMED'
      && normalizeStamp(b.start_time).slice(0, 10) === date
      && toMinutes(normalizeStamp(b.start_time).slice(11, 16)) < e && toMinutes(normalizeStamp(b.end_time).slice(11, 16)) > startMin);
    const busyPersonEmail = people.find((p) => overlaps(busyPerson.get(`${p}|${date}`) || [], startMin, e));
    if (room.max_people < people.length) {
      conflict = { type: 'capacity', message: `${room.name} fits at most ${room.max_people} people` };
    } else if (holder || overlaps(busyRoom.get(`${room.id}|${date}`) || [], startMin, e)) {
      conflict = {
        type: 'room',
        message: holder
          ? `${room.name} is booked ${normalizeStamp(holder.start_time).slice(11, 16)}–${normalizeStamp(holder.end_time).slice(11, 16)} by ${holder.organizer_name}`
          : `${room.name} is being booked right now`,
      };
    } else if (busyPersonEmail) {
      conflict = {
        type: 'person',
        message: busyPersonEmail === user.email ? 'You already have another meeting at this time' : `${busyPersonEmail} is in another meeting at this time`,
      };
    } else {
      available = true;
    }
  }

  const suggestions = available ? [] : rankSlots({
    rooms, days, busyRoom, busyPerson, request, now, limit: Math.min(Number(query.limit || 3), 10),
  });
  return {
    available,
    requested: {
      room_id: query.room_id || null, date, start: query.start || null, duration_minutes: duration, people: people.length,
    },
    conflict,
    suggestions,
  };
}

// Suggestions for a booking request that just failed with 409 (used by POST /bookings).
async function suggestFor(app, user, body) {
  try {
    const res = await check(app, user, {
      room_id: body.room_id, date: body.date, start: body.start, duration_minutes: body.duration_minutes, participants: body.participants,
    });
    return res.suggestions;
  } catch (e) {
    return [];
  }
}

module.exports = { check, suggestFor, rankSlots };
