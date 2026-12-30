import { performance } from 'node:perf_hooks';

const STATES = new Set(['active', 'inactive', 'expired', 'invalid', 'unavailable', 'not_configured']);
const LEASE_MS = 15000;
const denied = () => Object.assign(new Error('Desktop activation is required.'), { code: 'LICENSE_REQUIRED' });

// Authority comes only from the Electron parent's private MessagePort. No
// activation code, signing key, saved approval, URL or HTTP body is read here.
export function createRuntimeAccess({ required = false, now = Date.now, monotonicNow = () => performance.now(),
  schedule = setTimeout, cancel = clearTimeout, expectedParentPort } = {}) {
  let state = required ? 'inactive' : 'active', sequence = 0, expiresAt = null, leaseExpiresAt = null;
  let monoDeadline = 0, receivedMono = 0, lastWall = 0, timer = null, port = null, disconnected = false;
  const listeners = new Set();
  const currentSnapshot = () => ({ required, allowed: !required || state === 'active', state,
    expiresAt: required ? expiresAt : null, leaseExpiresAt: required ? leaseExpiresAt : null });
  function notify() {
    const value = currentSnapshot();
    for (const listener of [...listeners]) { try { listener(value); } catch { /* A consumer cannot grant authority. */ } }
  }
  function lock(next) {
    if (!required) return;
    const changed = state !== next || leaseExpiresAt !== null;
    state = next; leaseExpiresAt = null; monoDeadline = 0;
    if (timer !== null) cancel(timer); timer = null;
    if (changed) notify();
  }
  function refresh() {
    if (!required || state !== 'active') return;
    const wall = now(), mono = monotonicNow();
    if (!Number.isSafeInteger(wall) || wall <= 0 || !Number.isFinite(mono) || mono < receivedMono
      || wall < lastWall - 1000) { lock('invalid'); return; }
    lastWall = Math.max(lastWall, wall);
    if (wall >= expiresAt) lock('expired');
    else if (wall >= leaseExpiresAt || mono >= monoDeadline) lock('unavailable');
  }
  function arm() {
    if (timer !== null) cancel(timer); timer = null;
    refresh();
    if (!required || state !== 'active') return;
    const wait = Math.max(1, Math.min(expiresAt - now(), leaseExpiresAt - now(), monoDeadline - monotonicNow()));
    timer = schedule(() => { timer = null; refresh(); if (state === 'active') arm(); }, wait);
    timer?.unref?.();
  }
  function accept(message) {
    if (!required || message?.type !== 'license:lease') return;
    if (!message || typeof message !== 'object' || Array.isArray(message)
      || Object.keys(message).sort().join(',') !== 'expiresAt,leaseMs,sequence,state,type'
      || !Number.isSafeInteger(message.sequence) || message.sequence <= 0 || !STATES.has(message.state)
      || !Number.isSafeInteger(message.leaseMs)
      || (message.state === 'active' ? message.leaseMs < 1 || message.leaseMs > LEASE_MS : message.leaseMs !== 0)
      || !(message.expiresAt === null
        || Number.isSafeInteger(message.expiresAt) && message.expiresAt > 0)) { lock('invalid'); return; }
    // Replays cannot extend the current deadline or undo a newer revocation.
    if (message.sequence <= sequence) return;
    sequence = message.sequence;
    if (message.state !== 'active') { expiresAt = message.expiresAt; lock(message.state); return; }
    const wall = now(), mono = monotonicNow();
    if (!Number.isSafeInteger(wall) || wall <= 0 || !Number.isFinite(mono) || mono < 0
      || lastWall && wall < lastWall - 1000) { lock('invalid'); return; }
    if (message.expiresAt === null || message.expiresAt <= wall) {
      expiresAt = message.expiresAt; lock('expired'); return;
    }
    expiresAt = message.expiresAt; receivedMono = mono; lastWall = Math.max(lastWall, wall);
    const remainingMs = Math.min(message.leaseMs, expiresAt - wall);
    leaseExpiresAt = wall + remainingMs;
    monoDeadline = mono + remainingMs;
    state = 'active'; arm(); notify();
  }
  function allowed() { refresh(); return !required || state === 'active'; }
  return {
    allowed,
    snapshot() { refresh(); return currentSnapshot(); },
    assertAllowed() { if (!allowed()) throw denied(); },
    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('Invalid access listener.');
      listeners.add(listener); return () => listeners.delete(listener);
    },
    waitForLease(timeoutMs = 8000) {
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 30000) return Promise.reject(new TypeError('Invalid lease wait.'));
      if (allowed()) return Promise.resolve(true);
      return new Promise(resolve => {
        let waitingTimer;
        const listener = () => { if (allowed()) finish(true); };
        listeners.add(listener);
        const unsubscribe = () => listeners.delete(listener);
        const finish = value => { unsubscribe(); if (waitingTimer !== undefined) cancel(waitingTimer); resolve(value); };
        waitingTimer = schedule(() => finish(allowed()), timeoutMs);
      });
    },
    bindParentPort(candidate) {
      if (!required) return true;
      if (port || !candidate || candidate === null || typeof candidate.on !== 'function' || typeof candidate.postMessage !== 'function'
        || expectedParentPort !== undefined && candidate !== expectedParentPort) { if (!port) lock('unavailable'); return false; }
      port = candidate;
      port.on('message', event => { if (!disconnected) accept(event?.data); });
      const disconnect = () => { disconnected = true; lock('unavailable'); };
      port.on('close', disconnect);
      port.on('disconnect', disconnect);
      try { port.postMessage({ type: 'license:ready' }); }
      catch { disconnect(); return false; }
      return true;
    }
  };
}

// This edition is freely usable, including inside the desktop shell. Desktop
// session authentication, loopback checks and the user's AVE Key stay separate.
export const runtimeAccess = createRuntimeAccess();
