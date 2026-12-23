import { vi } from 'vitest';

export function stubLocalStorage() {
  const entries = new Map<string, string>();
  const removeItem = vi.fn((key: string) => entries.delete(key));
  vi.stubGlobal('localStorage', {
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem,
  });
  return { entries, removeItem };
}
