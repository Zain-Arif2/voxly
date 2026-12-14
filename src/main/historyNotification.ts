export async function persistHistoryAndNotify(
  persist: () => Promise<void>,
  notify: () => void,
): Promise<void> {
  await persist();
  notify();
}
