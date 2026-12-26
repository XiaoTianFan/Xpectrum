// Header reads only this tiny store. The transport, audio tools and controls
// are loaded on demand. The session key never lives in React or storage.
export type Access = 'inspect' | 'preview' | 'edit';
export type Grant = { access: Access; media: boolean };
type Entry = { label: string; time: number; failed: boolean };
export type ReviewChange = { summary: string; cueAt?: number };
export type ReviewInfo = { id: string; label: string; duration: number; sourceLength: number; start: number };
type Snapshot = {
  phase: 'idle' | 'connecting' | 'preparing' | 'connected';
  grant?: Grant;
  error?: string;
  review?: ReviewInfo;
  consoleReview?: ReviewInfo & { changes: ReviewChange[] };
  activity: Entry[];
  task?: { name: string; progress: number; phase: string };
};
let value: Snapshot = { phase: 'idle', activity: [] };
const subscribers = new Set<() => void>();
export const snapshot = () => value;
export function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
export function update(fields: Partial<Snapshot>) {
  value = { ...value, ...fields };
  for (const cb of subscribers) cb();
}
export function record(label: string, failed = false) {
  update({ activity: [{ label, time: Date.now(), failed }, ...value.activity.slice(0, 7)] });
}
export function clearInvalidReview(id?: string) {
  if (value.review && value.review.id !== id) update({ review: undefined });
}
