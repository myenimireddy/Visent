import type { Arm, Sample } from '../src/index.js';

export const curlRanges = {
  full: { extended: 145, flexed: 80 },
  shorter: { extended: 135, flexed: 95 },
} as const;
export type CurlRange = keyof typeof curlRanges;

export type Mode = 'motion' | 'curl';
export interface Trace {
  version: 1;
  mode: Mode;
  arm: Arm;
  curlRange?: CurlRange;
  trackingGraceMs?: number;
  confirmationMs?: number;
  /** Wall-clock time at the first recorded observation. */
  capturedAt?: string;
  samples: Sample<number | null>[];
}

export const sampleLimit = 18_000;

export function parseTrace(text: string): Trace {
  const trace = JSON.parse(text) as Partial<Trace> | null;
  if (!trace || trace.version !== 1 || (trace.mode !== 'motion' && trace.mode !== 'curl')
    || (trace.arm !== 'right' && trace.arm !== 'left') || !Array.isArray(trace.samples)
    || trace.samples.length > sampleLimit
    || (trace.curlRange !== undefined && trace.curlRange !== 'full' && trace.curlRange !== 'shorter')) {
    throw new Error('Invalid Visent recording');
  }

  const { trackingGraceMs } = trace;
  if (trackingGraceMs !== undefined && (
    typeof trackingGraceMs !== 'number' || !Number.isFinite(trackingGraceMs)
    || trackingGraceMs < 0 || trackingGraceMs > 500
  )) throw new Error('Invalid recording tracking grace period');

  const { confirmationMs } = trace;
  if (confirmationMs !== undefined && (
    typeof confirmationMs !== 'number' || !Number.isFinite(confirmationMs) || confirmationMs < 0 || confirmationMs > 500
  )) throw new Error('Invalid recording endpoint confirmation duration');

  const { capturedAt } = trace;
  if (capturedAt !== undefined) {
    const date = new Date(capturedAt);
    if (typeof capturedAt !== 'string' || !Number.isFinite(date.getTime()) || date.toISOString() !== capturedAt) {
      throw new Error('Invalid recording capture date');
    }
  }

  let previous = -Infinity;
  const samples = trace.samples.map(sample => {
    if (!sample || typeof sample.timestamp !== 'number' || !Number.isFinite(sample.timestamp)
      || sample.timestamp < previous) throw new Error('Invalid observation timestamp');
    const { value, timestamp } = sample;
    const max = trace.mode === 'motion' ? 1 : 180;
    if (!(trace.mode === 'curl' && value === null)
      && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max)) {
      throw new Error('Invalid observation value');
    }
    previous = timestamp;
    return { timestamp, value };
  });
  return { version: 1, mode: trace.mode, arm: trace.arm, curlRange: trace.curlRange, trackingGraceMs, confirmationMs, capturedAt, samples };
}

export function exampleTrace(mode: Mode, arm: Arm): Trace {
  const values = mode === 'motion' ? [0, 0.09, 0.025, 0.007] : [172, 100, 45, 48, 105, 165, 85, 40, 115, 166];
  const samples = mode === 'motion'
    ? values.map((value, index) => ({ timestamp: index * 180, value }))
    : values.flatMap((value, index) => [
      { timestamp: index * 220, value }, { timestamp: index * 220 + 100, value },
    ]);
  return { version: 1, mode, arm, confirmationMs: mode === 'curl' ? 100 : undefined, samples };
}
