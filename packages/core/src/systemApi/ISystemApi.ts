import type { makeSystemApi } from '../utils/getSystemApi/makeSystemApi.ts';

/** Typed administrative methods for native SystemApi acquisition. */
export type ISystemApi = ReturnType<typeof makeSystemApi>;
