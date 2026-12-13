import { openStore } from '../store.mjs';
import { createHost } from '../host.mjs';
import { stageRequests } from './stage.mjs';
export const workspace = (options) => stageRequests({ ...options, openStore, createHost });
