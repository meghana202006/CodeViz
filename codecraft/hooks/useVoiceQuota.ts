import { useEffect, useState, useSyncExternalStore } from 'react';
import { subscribeVoiceQuota, voiceQuotaResetsAt } from '@/lib/speechAudio';

/**
 * Whether Alex is on the device voice because Gemini's free voice quota is used up, and until
 * when. Clears itself when the reset time passes.
 */
export function useVoiceQuota() {
  const resetsAt = useSyncExternalStore(subscribeVoiceQuota, voiceQuotaResetsAt, () => 0);
  const [, setTick] = useState(0);
  const [isEdge, setIsEdge] = useState(true);

  useEffect(() => {
    setIsEdge(/\bEdg\//.test(navigator.userAgent));
  }, []);

  // Re-render once the quota resets, so the note disappears on its own.
  useEffect(() => {
    if (!resetsAt) return;
    const id = window.setTimeout(() => setTick((tick) => tick + 1), Math.max(0, resetsAt - Date.now()) + 500);
    return () => window.clearTimeout(id);
  }, [resetsAt]);

  const limited = resetsAt > Date.now();
  const until = limited
    ? new Date(resetsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : '';
  return { limited, until, isEdge };
}
