export async function captureSelectionWithClipboard<T>(
  snapshotClipboard: () => Promise<T>,
  clearClipboard: () => Promise<void>,
  sendCopyShortcut: () => Promise<void>,
  readSelectedText: () => Promise<string>,
  restoreClipboard: (snapshot: T) => Promise<void>,
): Promise<string> {
  const snapshot = await snapshotClipboard();
  try {
    await clearClipboard();
    await sendCopyShortcut();
    const selectedText = await readSelectedText();
    if (!selectedText.trim()) throw new Error("Select text in the target app before using rewrite.");
    return selectedText;
  } finally {
    await restoreClipboard(snapshot);
  }
}
