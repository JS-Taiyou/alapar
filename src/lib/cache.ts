import type { Participant } from "./types";

const DB_NAME = "alapar-cache";
const DB_VERSION = 1;

const STORES = {
  registries: "registries",
  registryData: "registry-data",
  transactions: "transactions",
  balance: "balance",
  exercises: "exercises",
  meta: "meta",
} as const;

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.registries)) {
        db.createObjectStore(STORES.registries, { keyPath: "userId" });
      }
      if (!db.objectStoreNames.contains(STORES.registryData)) {
        db.createObjectStore(STORES.registryData, { keyPath: "registryId" });
      }
      if (!db.objectStoreNames.contains(STORES.transactions)) {
        const txStore = db.createObjectStore(STORES.transactions, {
          keyPath: "key",
        });
        txStore.createIndex("registryId", "registryId");
      }
      if (!db.objectStoreNames.contains(STORES.balance)) {
        db.createObjectStore(STORES.balance, { keyPath: "registryId" });
      }
      if (!db.objectStoreNames.contains(STORES.exercises)) {
        db.createObjectStore(STORES.exercises, { keyPath: "registryId" });
      }
      if (!db.objectStoreNames.contains(STORES.meta)) {
        db.createObjectStore(STORES.meta, { keyPath: "key" });
      }
    };
  });
}

async function get<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const request = store.get(key);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result as T | undefined);
  });
}

async function put(storeName: string, value: unknown): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const request = store.put(value);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  });
}

async function deleteEntry(storeName: string, key: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const request = store.delete(key);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  });
}

async function getAllKeys(storeName: string): Promise<IDBValidKey[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const request = store.getAllKeys();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function getAllByIndex(
  storeName: string,
  indexName: string,
  key: string,
): Promise<unknown[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const index = store.index(indexName);
    const request = index.getAll(key);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export interface SerializedExercise {
  id: string;
  registry_id: string;
  startDate: string;
  endDate: string;
  transactionCount: number;
  totalAmount: number;
}

export interface SerializedTransaction {
  id: string;
  registry_id: string;
  description: string;
  amount: number;
  originalAmount: number;
  type: "unico" | "parcialidad" | "recurrente" | "pago" | "ajuste";
  exerciseId: string | null;
  installmentCurrent: number | null;
  installmentTotal: number | null;
  recurringDisabled?: boolean;
  recurringGroupId: string;
  notes: string;
  splitJson: {
    splits: { userId: string; percentage: number; amount: number }[];
    mode?: "auto" | "percentage" | "fixed";
  };
  relatedTransactionId: string | null;
  creatorId: string | null;
  userPaid: string;
  createdAt: string;
}

export interface CachedHistoryList {
  registryId: string;
  /** Book stamp when this list was fetched; matches state.lastModified → 0 calls. */
  lastModified: string | null;
  /** Plan flag when fetched; a Free→Pro upgrade unlocks older cuts without bumping lastModified. */
  isPro: boolean;
  exercises: SerializedExercise[];
  personalTotals: Record<string, number>;
  lockedCount: number | null;
  cachedAt: number;
}

export interface CachedExerciseDetail {
  key: string;
  registryId: string;
  exerciseId: string;
  exercise: SerializedExercise;
  transactions: SerializedTransaction[];
  participants: Participant[];
  personalTotal: number;
  cachedAt: number;
}

export interface CachedRegistryData {
  registryId: string;
  transactions: unknown[];
  transactionPayments: unknown[];
  balance: number;
  balanceEntries: unknown[];
  users: unknown[];
  currentUserId: string;
  defaultSplit: unknown;
  spawnCandidates: unknown[];
  entityIds: string[];
  entities: { id: string; name: string; color: string }[];
  lastModified: string | null;
  /** Absent on snapshots cached before the book's line existed. */
  remainderQueue?: string[];
  cachedAt: number;
}

/**
 * True when a cached history list is guaranteed current with the book's live
 * state, so opening History requires zero network calls to Cloudflare.
 */
export function isHistoryCacheFresh(
  entry: CachedHistoryList | undefined,
  currentLastModified: string | null,
  currentIsPro: boolean,
): boolean {
  if (!entry) return false;
  if (entry.isPro !== currentIsPro) return false;
  if (!currentLastModified || !entry.lastModified) return false;
  return entry.lastModified === currentLastModified;
}

function exerciseDetailKey(registryId: string, exerciseId: string): string {
  return `${registryId}:ex:${exerciseId}`;
}

export const cache = {
  getRegistrySnapshot(registryId: string): Promise<CachedRegistryData | undefined> {
    return get<CachedRegistryData>(STORES.registryData, registryId);
  },

  async setRegistrySnapshot(snapshot: Omit<CachedRegistryData, "cachedAt">): Promise<void> {
    await put(STORES.registryData, {
      ...snapshot,
      cachedAt: Date.now(),
    } satisfies CachedRegistryData);
  },

  async getHistoryList(registryId: string): Promise<CachedHistoryList | undefined> {
    const raw = await get<Partial<CachedHistoryList>>(STORES.exercises, registryId);
    // Guard against pre-B1 records that lacked personalTotals/isPro.
    if (
      !raw ||
      !Array.isArray(raw.exercises) ||
      typeof raw.personalTotals !== "object" ||
      raw.personalTotals === null ||
      typeof raw.isPro !== "boolean"
    ) {
      return undefined;
    }
    return raw as CachedHistoryList;
  },

  async setHistoryList(entry: Omit<CachedHistoryList, "cachedAt">): Promise<void> {
    await put(STORES.exercises, {
      ...entry,
      cachedAt: Date.now(),
    } satisfies CachedHistoryList);
  },

  async getExerciseDetail(
    registryId: string,
    exerciseId: string,
  ): Promise<CachedExerciseDetail | undefined> {
    const raw = await get<Partial<CachedExerciseDetail>>(
      STORES.transactions,
      exerciseDetailKey(registryId, exerciseId),
    );
    if (
      !raw ||
      !raw.exercise ||
      !Array.isArray(raw.transactions) ||
      !Array.isArray(raw.participants)
    ) {
      return undefined;
    }
    return raw as CachedExerciseDetail;
  },

  async setExerciseDetail(detail: Omit<CachedExerciseDetail, "key" | "cachedAt">): Promise<void> {
    await put(STORES.transactions, {
      ...detail,
      key: exerciseDetailKey(detail.registryId, detail.exerciseId),
      cachedAt: Date.now(),
    } satisfies CachedExerciseDetail);
  },

  /**
   * Drop the active snapshot and history list after a "Cortar" settle while
   * keeping immutable past cut details cached in `STORES.transactions`.
   */
  async invalidateActiveAndHistoryList(registryId: string): Promise<void> {
    await Promise.all([
      deleteEntry(STORES.registryData, registryId),
      deleteEntry(STORES.balance, registryId),
      deleteEntry(STORES.exercises, registryId),
    ]);
  },

  async invalidateRegistry(registryId: string): Promise<void> {
    const entries = (await getAllByIndex(STORES.transactions, "registryId", registryId)) as Array<{
      key: string;
    }>;
    await Promise.all([
      deleteEntry(STORES.registryData, registryId),
      deleteEntry(STORES.balance, registryId),
      deleteEntry(STORES.exercises, registryId),
      ...entries.map((e) => deleteEntry(STORES.transactions, e.key)),
    ]);
  },

  async getLastActiveRegistry(): Promise<string | null> {
    const entry = await get<{ key: string; value: string }>(STORES.meta, "lastActiveRegistry");
    return entry?.value ?? null;
  },

  async setLastActiveRegistry(registryId: string): Promise<void> {
    await put(STORES.meta, { key: "lastActiveRegistry", value: registryId });
  },

  async clearAll(): Promise<void> {
    const db = await openDB();
    const storeNames = Array.from(db.objectStoreNames);
    for (const name of storeNames) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(name, "readwrite");
        const store = tx.objectStore(name);
        const request = store.clear();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve();
      });
    }
  },

  async cleanOrphanedEntries(validRegistryIds: string[]): Promise<void> {
    const validSet = new Set(validRegistryIds);

    const registryDataKeys = await getAllKeys(STORES.registryData);
    const balanceKeys = await getAllKeys(STORES.balance);
    const exerciseKeys = await getAllKeys(STORES.exercises);

    const orphanedIds = new Set<string>();
    for (const key of [...registryDataKeys, ...balanceKeys, ...exerciseKeys]) {
      if (!validSet.has(key as string)) {
        orphanedIds.add(key as string);
      }
    }

    for (const id of orphanedIds) {
      await this.invalidateRegistry(id);
    }
  },
};
