// Continue a long main-thread operation after input and painting.
// scheduler.yield avoids the nested timer delay where supported.
export function yieldToBrowser() {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return scheduler?.yield?.() ?? new Promise<void>((resolve) => setTimeout(resolve, 0));
}
