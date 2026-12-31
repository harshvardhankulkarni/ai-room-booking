import { useEffect, useState } from 'react';

// True while the CSS media query matches; follows window resizes and phone rotation.
export function useMedia(query) {
  const get = () => typeof window !== 'undefined' && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

// Phones and narrow tablets: the schedule turns sideways (time runs down the screen).
export const NARROW = '(max-width: 1023px)';
