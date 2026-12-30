// Community desktop and ordinary browsers use the same radar, without a
// membership window, activation link, or payment bridge.
export function notifyServiceUnavailable(win = globalThis.window) {
  const EventType = win?.CustomEvent || globalThis.CustomEvent;
  if (typeof win?.dispatchEvent === 'function' && typeof EventType === 'function')
    win.dispatchEvent(new EventType('radar-service-unavailable'));
}
