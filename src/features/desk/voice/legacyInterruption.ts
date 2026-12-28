// Older call gateways sent these status messages as final assistant speech.
export function isLegacyInterruption(text?: string | null) {
  const line = text?.trim();
  return line === 'Reply interrupted.' || line === '回答已中断。';
}
