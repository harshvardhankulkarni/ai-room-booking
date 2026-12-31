import { toMin } from './time.js';

// Is today finished for booking (closed, or less than the shortest meeting left)? An /availability answer.
export function dayIsOver(data) {
  if (data.closed) return true;
  if (!data.now || data.date !== data.now.date) return false;
  return data.now.minutes + (data.min_duration || 15) > toMin(data.office_end);
}
