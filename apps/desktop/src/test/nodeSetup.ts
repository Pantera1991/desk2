import { afterAll, vi } from "vitest";

// Lightweight in-memory Web Storage for node-environment tests that only persist keys
// (avoids spinning up a full happy-dom window for pure storage/logic tests).
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map<string, string>();
  const storage = new Proxy(
    {
      get length() {
        return store.size;
      },
      clear() {
        store.clear();
      },
      getItem(key: string) {
        const k = String(key);
        return store.has(k) ? store.get(k)! : null;
      },
      key(index: number) {
        return [...store.keys()][index] ?? null;
      },
      removeItem(key: string) {
        store.delete(String(key));
      },
      setItem(key: string, value: string) {
        store.set(String(key), String(value));
      },
    } as Storage,
    {
      ownKeys: () => [...store.keys()],
      getOwnPropertyDescriptor: (_, key) =>
        typeof key === "string" && store.has(key)
          ? { enumerable: true, configurable: true, value: store.get(key) }
          : undefined,
      get: (target, prop, receiver) =>
        prop in target
          ? Reflect.get(target, prop, receiver)
          : typeof prop === "string"
            ? store.get(prop)
            : undefined,
    },
  );
  globalThis.localStorage = storage;
}

afterAll(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (typeof globalThis.localStorage !== "undefined") {
    globalThis.localStorage.clear();
  }
});
