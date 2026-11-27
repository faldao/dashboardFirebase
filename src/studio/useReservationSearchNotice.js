import { useEffect, useState } from 'react';

// A slow read can retry inside the backend without asking the guest to send
// another message. This is a temporary status, never a conversational reply.
export function useReservationSearchNotice({ active, requestKey, delayMs = 4000 }) {
  const [visibleRequest, setVisibleRequest] = useState(null);
  useEffect(() => {
    if (!active) return;
    let current = true;
    const timer = setTimeout(() => { if (current) setVisibleRequest(requestKey); }, delayMs);
    return () => { current = false; clearTimeout(timer); };
  }, [active, requestKey, delayMs]);
  return active && visibleRequest === requestKey ? 'Dame un momento más, sigo buscando tu reserva.' : '';
}
