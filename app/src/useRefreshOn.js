import { useEffect } from 'react';

// Reload a page's data when a booking is made elsewhere (e.g. the side bar's "Book a room").
export function useRefreshOn(load) {
  useEffect(() => {
    const on = () => load();
    window.addEventListener('bookings:changed', on);
    return () => window.removeEventListener('bookings:changed', on);
  }, [load]);
}
