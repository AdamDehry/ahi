/* ============================================================
   indexeddb-fake.ts — the IndexedDB surface the voice outbox touches.

   The outbox reaches storage through a small, fixed set of calls: open with
   an upgrade that creates one store and one index, then put / get / delete /
   index.getAll inside transactions. Faking exactly that is the whole test
   seam — lib/voice-outbox-db.ts carries no test hook and needs none.

   Three behaviours are modelled deliberately, because the production code
   depends on each:

     • A transaction COMPLETES on its own tick, after its requests settle.
       putVoiceNote resolves on `oncomplete`, not on request success, and a
       fake that fired them together could not tell the difference.
     • A failing request ABORTS its transaction. That is how quota
       exhaustion arrives, and the fail-open path hangs off it.
     • Records are COPIED in and out, as a real engine's structured clone
       does — so a test cannot be fooled by a caller mutating a live
       reference. (Blobs are passed by reference; they are immutable.)

   `failWrites`, `failReads` and `failOpen` are the injectable faults.
   ============================================================ */

type Handler = (() => void) | null;

interface StoredIndex {
  name: string;
  keyPath: string;
}

class FakeIDBStoreData {
  readonly records = new Map<string, Record<string, unknown>>();
  readonly indexes = new Map<string, StoredIndex>();
  constructor(readonly name: string, readonly keyPath: string) {}
}

export class FakeIDBRequest<T> {
  result!: T;
  error: unknown = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
}

class FakeIDBIndex {
  constructor(private readonly tx: FakeIDBTransaction, private readonly data: FakeIDBStoreData, private readonly index: StoredIndex) {}

  getAll(): FakeIDBRequest<Record<string, unknown>[]> {
    return this.tx.enqueue(() => {
      if (this.tx.factory.failReads) throw new Error("UnknownError");
      const rows = [...this.data.records.values()].map((r) => ({ ...r }));
      rows.sort((a, b) => {
        const av = a[this.index.keyPath] as number;
        const bv = b[this.index.keyPath] as number;
        return av < bv ? -1 : av > bv ? 1 : 0;
      });
      return rows;
    });
  }
}

class FakeIDBObjectStore {
  constructor(private readonly tx: FakeIDBTransaction, private readonly data: FakeIDBStoreData) {}

  put(value: Record<string, unknown>): FakeIDBRequest<string> {
    if (this.tx.mode !== "readwrite") throw new Error("ReadOnlyError");
    return this.tx.enqueue(() => {
      if (this.tx.factory.failWrites) throw new Error("QuotaExceededError");
      const key = value[this.data.keyPath] as string;
      this.data.records.set(key, { ...value });
      return key;
    });
  }

  get(key: string): FakeIDBRequest<Record<string, unknown> | undefined> {
    return this.tx.enqueue(() => {
      if (this.tx.factory.failReads) throw new Error("UnknownError");
      const found = this.data.records.get(key);
      return found ? { ...found } : undefined;
    });
  }

  delete(key: string): FakeIDBRequest<undefined> {
    if (this.tx.mode !== "readwrite") throw new Error("ReadOnlyError");
    return this.tx.enqueue(() => {
      if (this.tx.factory.failWrites) throw new Error("QuotaExceededError");
      this.data.records.delete(key);
      return undefined;
    });
  }

  createIndex(name: string, keyPath: string): void {
    this.data.indexes.set(name, { name, keyPath });
  }

  index(name: string): FakeIDBIndex {
    const index = this.data.indexes.get(name);
    if (!index) throw new Error(`NotFoundError: no index ${name}`);
    return new FakeIDBIndex(this.tx, this.data, index);
  }
}

class FakeIDBTransaction {
  error: unknown = null;
  oncomplete: Handler = null;
  onabort: Handler = null;
  onerror: Handler = null;
  private pending = 0;
  private settled = false;

  constructor(
    readonly db: FakeIDBDatabase,
    readonly mode: "readonly" | "readwrite",
    readonly factory: FakeIDBFactory,
  ) {}

  objectStore(name: string): FakeIDBObjectStore {
    const data = this.db.stores.get(name);
    if (!data) throw new Error(`NotFoundError: no object store ${name}`);
    return new FakeIDBObjectStore(this, data);
  }

  enqueue<T>(work: () => T): FakeIDBRequest<T> {
    const request = new FakeIDBRequest<T>();
    this.pending += 1;
    queueMicrotask(() => {
      if (this.settled) return;
      let value: T;
      try {
        value = work();
      } catch (err) {
        request.error = err;
        request.onerror?.();
        this.abort(err);
        return;
      }
      request.result = value;
      request.onsuccess?.();
      this.pending -= 1;
      // Completion is its own tick: a caller may still be queuing requests
      // in the block that created the transaction.
      queueMicrotask(() => {
        if (this.settled || this.pending > 0) return;
        this.settled = true;
        this.oncomplete?.();
      });
    });
    return request;
  }

  private abort(err: unknown): void {
    if (this.settled) return;
    this.settled = true;
    this.error = err;
    this.onerror?.();
    this.onabort?.();
  }
}

class FakeIDBDatabase {
  readonly stores = new Map<string, FakeIDBStoreData>();

  constructor(readonly name: string, readonly version: number, private readonly factory: FakeIDBFactory) {}

  get objectStoreNames(): { contains: (name: string) => boolean } {
    return { contains: (name: string) => this.stores.has(name) };
  }

  createObjectStore(name: string, options: { keyPath: string }): FakeIDBObjectStore {
    const data = new FakeIDBStoreData(name, options.keyPath);
    this.stores.set(name, data);
    // The upgrade transaction only ever calls createIndex on what it returns.
    return new FakeIDBObjectStore(new FakeIDBTransaction(this, "readwrite", this.factory), data);
  }

  transaction(name: string, mode: "readonly" | "readwrite"): FakeIDBTransaction {
    if (!this.stores.has(name)) throw new Error(`NotFoundError: no object store ${name}`);
    return new FakeIDBTransaction(this, mode, this.factory);
  }
}

class FakeIDBOpenRequest {
  result!: FakeIDBDatabase;
  error: unknown = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  onblocked: Handler = null;
}

export class FakeIDBFactory {
  /** Every put/delete raises QuotaExceededError and aborts its transaction. */
  failWrites = false;
  /** Set to make every single read fail, as a database that broke under the page does. */
  failReads = false;
  /** open() errors — no database at all (private mode, evicted storage). */
  failOpen = false;
  private readonly databases = new Map<string, FakeIDBDatabase>();

  open(name: string, version: number): FakeIDBOpenRequest {
    const request = new FakeIDBOpenRequest();
    queueMicrotask(() => {
      if (this.failOpen) {
        request.error = new Error("InvalidStateError: storage unavailable");
        request.onerror?.();
        return;
      }
      let db = this.databases.get(name);
      const fresh = !db;
      if (!db) {
        db = new FakeIDBDatabase(name, version, this);
        this.databases.set(name, db);
      }
      request.result = db;
      if (fresh) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  }

  /** How many records the store holds, read straight off the fake — the
   *  assertion that the audio really is on disk, not merely reported as. */
  rawCount(dbName: string, storeName: string): number {
    return this.databases.get(dbName)?.stores.get(storeName)?.records.size ?? 0;
  }

  rawKeys(dbName: string, storeName: string): string[] {
    const store = this.databases.get(dbName)?.stores.get(storeName);
    return store ? [...store.records.keys()] : [];
  }

  rawGet(dbName: string, storeName: string, key: string): Record<string, unknown> | undefined {
    return this.databases.get(dbName)?.stores.get(storeName)?.records.get(key);
  }
}

/** Install a fresh factory as `globalThis.indexedDB`. Returns it. */
export function installFakeIndexedDb(): FakeIDBFactory {
  const factory = new FakeIDBFactory();
  (globalThis as Record<string, unknown>).indexedDB = factory;
  return factory;
}
