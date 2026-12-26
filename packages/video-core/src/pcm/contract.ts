import type { Time } from '../time';

export const PCM_MIX_RATE = 48000;
export const PCM_MAX_CHANNELS = 2;

/** A half-open timeline range mapped to the original media clock. */
export interface Mapping {
  start: Time;
  end: Time;
  sourceStart: Time;
  speed: Time;
}

/** Planar PCM. Each channel has one Float32 value per frame at the given rate. */
export interface PcmWindow {
  first: number;
  rate: number;
  planes: Float32Array[];
}

/** Half-open frame range on the clock identified by rate. */
export interface WindowPlan {
  first: number;
  end: number;
  rate: number;
  channels: number;
}

export type BoundaryMode = 'require-support' | 'edge-hold-v0' | 'valid-taps-v0';
export interface SourceBoundary {
  mode: Exclude<BoundaryMode, 'require-support'>;
  valid: { start: Time; end: Time };
}
