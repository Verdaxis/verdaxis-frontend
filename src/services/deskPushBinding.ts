// Shared with the classic worker in public/sw-desk.js. Never store an endpoint,
// user ID, push keys or notification contents. A missing record is reserved
// for browsers that have never opted in under the binding protocol.
const DB = 'verdaxis-desk-push';
const STORE = 'binding';
const KEY = 'current';
const validBinding = (value: unknown): value is string => typeof value === 'string' && /^v1:[0-9a-f]{64}$/.test(value);

type State =
  | { revision: string; state: 'pending'; ownerHash?: string }
  | { revision: string; state: 'active'; subscription: string; binding: string; ownerHash?: string; language?: 'en' | 'zh' }
  | { revision?: string; state: 'retired' };

// Compare and replace in one transaction. Overlapping tabs cannot both claim
// the same pending revision. Only report success once the write is durable.
function access<T>(
  mode: IDBTransactionMode,
  visit: (value: State | undefined, store: IDBObjectStore) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    let blocked = false;
    open.onblocked = () => {
      blocked = true;
      reject(new Error('Push storage blocked'));
    };
    open.onerror = () => reject(open.error);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (blocked) return;
        const tx = db.transaction(STORE, mode);
        const store = tx.objectStore(STORE);
        const read = store.get(KEY);
        let result: T;
        read.onsuccess = () => {
          try {
            result = visit(read.result, store);
          } catch {
            tx.abort();
          }
        };
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => resolve(result);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

async function marker(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Never store a stable identity across enrollments.
const ownerMarker = (revision: string, owner: string) => marker(JSON.stringify([revision, owner]));

function enrollment(record: State | undefined): string | null {
  return record?.state === 'active' || record?.state === 'pending' ? record.revision : null;
}

/** Snapshot at the start of an opt-in, before the user responds to a prompt.
 * Include abandoned pending enrollments and previously rotated endpoints. */
export function deskPushRevision(): Promise<string | null> {
  return access('readonly', enrollment);
}

/** A slow permission prompt must not replace a newer enrollment in another tab. */
export async function beginDeskPushBinding(expectedRevision?: string | null, owner?: string): Promise<string> {
  const revision = crypto.randomUUID();
  const ownerHash = owner === undefined ? undefined : await ownerMarker(revision, owner);
  const reserved = await access('readwrite', (current, store) => {
    if (expectedRevision !== undefined && enrollment(current) !== expectedRevision) return false;
    store.put({ state: 'pending', revision, ownerHash }, KEY);
    return true;
  });
  if (!reserved) throw new Error('Push enrollment changed');
  return revision;
}

/** A delayed subscription response cannot undo a logout or another enrollment. */
export async function commitDeskPushBinding(
  revision: string, endpoint: string, binding: unknown, owner?: string,
): Promise<boolean> {
  if (!revision || !endpoint || !validBinding(binding)) return false;
  try {
    const subscription = await marker(endpoint);
    const ownerHash = owner === undefined ? undefined : await ownerMarker(revision, owner);
    return await access('readwrite', (current, store) => {
      if (current?.state !== 'pending' || current.revision !== revision) return false;
      if (current.ownerHash !== undefined && current.ownerHash !== ownerHash) return false;
      const language = typeof document === 'undefined' ? undefined : document.documentElement.lang;
      store.put({ state: 'active', revision, subscription, binding, ownerHash,
        language: language === 'zh' || language === 'en' ? language : undefined }, KEY);
      return true;
    });
  } catch {
    return false;
  }
}

// A second language switch can select the already-saved value while the
// first switch is still verifying the owner. It also supersedes that write.
let languageRequest = 0;

/** Let this device use the same language as the signed-in buyer. A late
 * language change cannot reactivate or modify someone else's enrollment. */
export async function updateDeskPushLanguage(owner: string, language: 'en' | 'zh'): Promise<void> {
  const request = ++languageRequest;
  try {
    const record = await access('readonly', value => value);
    if (record?.state !== 'active' || !record.ownerHash || record.language === language) return;
    const hash = await ownerMarker(record.revision, owner);
    if (hash !== record.ownerHash || request !== languageRequest) return;
    await access('readwrite', (current, store) => {
      if (request === languageRequest && current?.state === 'active'
        && current.revision === record.revision && current.ownerHash === hash) {
        store.put({ ...current, language }, KEY);
      }
    });
  } catch {
    // With no persisted preference the worker can still use the device language.
  }
}

/** The settings UI needs only the local revision, never the server's proof. */
export async function currentDeskPushBinding(endpoint: string, owner?: string): Promise<string | null> {
  if (!endpoint) return null;
  try {
    const subscription = await marker(endpoint);
    const read = () => access('readonly', current => current?.state === 'active'
      && current.subscription === subscription && validBinding(current.binding)
      && typeof current.revision === 'string' && current.revision ? current : null);
    const record = await read();
    if (!record || owner === undefined) return record?.revision ?? null;
    const hash = await ownerMarker(record.revision, owner);
    return record.ownerHash === hash && (await read())?.revision === record.revision ? record.revision : null;
  } catch {
    return null;
  }
}

// A specific enrollment may finish opt-out until superseded. Sign-out
// (undefined) requires its tombstone. A browser-only cleanup (null) must
// never interrupt an active or pending enrollment, even in another tab.
export function isCurrentDeskPushRevision(revision: string | null | undefined, requirePending = false): Promise<boolean> {
  return access('readonly', current => {
    // A retired revision permits its own cleanup, never registration.
    if (requirePending) return current?.state === 'pending' && current.revision === revision;
    if (revision === null) return current === undefined || current?.state === 'retired';
    if (revision === undefined) return current?.state === 'retired' && current.revision === undefined;
    return Boolean(revision && current?.revision === revision);
  }).catch(() => false);
}

/** Omit the revision only on identity change. Retain a tombstone even if no
 * device was enrolled, so a legacy sender cannot bypass a prior sign-out. */
export function retireDeskPushBinding(expectedRevision?: string | null): Promise<boolean> {
  return access('readwrite', (current, store) => {
    if (expectedRevision === null && enrollment(current) !== null) return false;
    if (expectedRevision != null && (!expectedRevision || current?.revision !== expectedRevision)) return false;
    store.put({ state: 'retired', revision: expectedRevision ?? undefined }, KEY);
    return true;
  }).catch(() => false);
}

/** A fresh document can restore a different authenticated profile without a
 * logout event. Recheck the caller and local revision after hashing, so a
 * delayed restore cannot retire a newer opt-in or a browser-only opt-out. */
export async function retireMismatchedDeskPushBinding(
  owner: string, isCurrent: () => boolean, enrollment = deskPushRevision(),
): Promise<string | null> {
  try {
    const revision = await enrollment;
    if (!revision || !isCurrent()) return null;
    const hash = await ownerMarker(revision, owner);
    return await access('readwrite', (current, store) => {
      if (!current || current.state === 'retired' || current.revision !== revision
        || current.ownerHash === hash || !isCurrent()) return null;
      const retired = crypto.randomUUID();
      store.put({ state: 'retired', revision: retired }, KEY);
      return retired;
    });
  } catch {
    return null;
  }
}
