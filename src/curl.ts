import type { EventProcessor } from './contracts.js';
import { resetOnTrackingLoss, sequence, sustained } from './rules.js';

export type Arm = 'left' | 'right';
export interface Landmark {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly visibility?: number;
}
export type CurlEvent = { readonly type: 'rep.completed'; readonly count: number; readonly arm: Arm };

export type CurlPhase = 'extend' | 'curl' | 'lower' | 'tracking-lost';

export interface CurlOptions {
  readonly arm?: Arm;
  readonly extended?: number;
  readonly flexed?: number;
  readonly maxGapMs?: number;
  readonly trackingGraceMs?: number;
  /** How long an endpoint must be observed before the sequence advances. */
  readonly confirmationMs?: number;
  readonly onPhase?: (phase: CurlPhase) => void;
}

/** Computes elbow flexion from MediaPipe-compatible world landmark coordinates. */
export function elbowAngle(landmarks: readonly Landmark[], arm: Arm, minVisibility = 0.6): number | null {
  const offset = arm === 'left' ? 0 : 1;
  const shoulder = landmarks[11 + offset];
  const elbow = landmarks[13 + offset];
  const wrist = landmarks[15 + offset];
  if (!shoulder || !elbow || !wrist) return null;
  if ([shoulder, elbow, wrist].some(point => !(point.visibility! >= minVisibility))) return null;

  const upper = [shoulder.x - elbow.x, shoulder.y - elbow.y, shoulder.z - elbow.z] as const;
  const lower = [wrist.x - elbow.x, wrist.y - elbow.y, wrist.z - elbow.z] as const;
  const lengths = Math.hypot(...upper) * Math.hypot(...lower);
  if (!(lengths > 0 && Number.isFinite(lengths))) return null;
  const cosine = (upper[0] * lower[0] + upper[1] * lower[1] + upper[2] * lower[2]) / lengths;
  return Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;
}

export function createCurlProcessor({
  arm = 'right',
  extended = 145,
  flexed = 80,
  maxGapMs = 500,
  trackingGraceMs = 0,
  confirmationMs = 0,
  onPhase,
}: CurlOptions = {}): EventProcessor<number | null, CurlEvent> {
  if (!(0 <= flexed && flexed < extended && extended <= 180)) {
    throw new RangeError('Invalid curl angle thresholds');
  }
  if (!Number.isFinite(trackingGraceMs) || trackingGraceMs < 0 || trackingGraceMs > maxGapMs) {
    throw new RangeError('Invalid curl tracking grace period');
  }
  const isExtended = (angle: number | null) => angle !== null && angle >= extended;
  const steps = [isExtended, (angle: number | null) => angle !== null && angle <= flexed, isExtended];
  const movement = sequence({ steps, overlap: true });
  const confirmation = sustained<boolean>(Boolean, confirmationMs);
  const tracked = (angle: number | null) => angle !== null && Number.isFinite(angle) && angle >= 0 && angle <= 180;
  const rule = resetOnTrackingLoss<number | null>({
    reset() {
      movement.reset();
      confirmation.reset();
    },
    update(sample) {
      const matches = steps[movement.nextStep]!(sample.value);
      if (!confirmation.update({ timestamp: sample.timestamp, value: matches })) return false;
      confirmation.reset();
      return movement.update(sample);
    },
  }, tracked, maxGapMs);
  const phases = ['extend', 'curl', 'lower'] as const;

  let count = 0;
  let lostAt: number | undefined;
  return sample => {
    if (!tracked(sample.value)) {
      lostAt ??= sample.timestamp;
      confirmation.reset();
      if (sample.timestamp - lostAt >= trackingGraceMs) rule.reset();
      onPhase?.('tracking-lost');
      return [];
    }

    if (lostAt !== undefined && sample.timestamp - lostAt >= trackingGraceMs) rule.reset();
    lostAt = undefined;
    const completed = rule.update(sample);
    onPhase?.(phases[movement.nextStep]!);
    return completed ? [{ type: 'rep.completed', count: ++count, arm }] : [];
  };
}
