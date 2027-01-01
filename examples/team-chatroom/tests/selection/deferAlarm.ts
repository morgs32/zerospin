import { vi } from 'vitest';

export function deferAlarm(storage: DurableObjectStorage) {
  const setAlarm = storage.setAlarm.bind(storage);
  return vi
    .spyOn(storage, 'setAlarm')
    .mockImplementation(() => setAlarm(Date.UTC(2100, 0)));
}
