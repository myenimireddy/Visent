import type { Sample } from './contracts.js';

export interface Rule<Value> {
  update(sample: Sample<Value>): boolean;
  reset(): void;
}

/** Fires once when a sampled condition has held for the configured duration. */
export function sustained<Value>(predicate: (value: Value) => boolean, durationMs: number): Rule<Value> {
  if (!Number.isFinite(durationMs) || durationMs < 0) throw new RangeError('Invalid duration');

  let since: number | undefined;
  let fired = false;
  function reset() {
    since = undefined;
    fired = false;
  }
  return {
    reset,
    update({ timestamp, value }) {
      if (!predicate(value)) {
        reset();
        return false;
      }
      since ??= timestamp;
      if (fired || timestamp - since < durationMs) return false;
      fired = true;
      return true;
    },
  };
}

export interface SequenceOptions<Value> {
  readonly steps: readonly ((value: Value) => boolean)[];
  readonly timeoutMs?: number;
  /** Reuse a matching final observation as the first step of the next sequence. */
  readonly overlap?: boolean;
}

export interface SequenceRule<Value> extends Rule<Value> {
  readonly nextStep: number;
}

/** Advances at most one step per sample and fires when the last step matches. */
export function sequence<Value>({ steps, timeoutMs = Infinity, overlap = false }: SequenceOptions<Value>): SequenceRule<Value> {
  if (steps.length < 2 || !(timeoutMs > 0)) throw new RangeError('Invalid sequence');

  let index = 0;
  let started = 0;
  function reset() { index = 0; }
  return {
    get nextStep() { return index; },
    reset,
    update({ timestamp, value }) {
      if (index > 0 && timestamp - started > timeoutMs) reset();
      if (!steps[index]!(value)) return false;

      if (index === 0) started = timestamp;
      index++;
      if (index !== steps.length) return false;

      reset();
      if (overlap && steps[0]!(value)) {
        started = timestamp;
        index = 1;
      }
      return true;
    },
  };
}

/** Clears a pending rule on an explicit tracking failure or a gap in samples. */
export function resetOnTrackingLoss<Value>(
  rule: Rule<Value>,
  isTracked: (value: Value) => boolean,
  maxGapMs: number,
): Rule<Value> {
  if (!(maxGapMs > 0)) throw new RangeError('Invalid tracking gap');
  let last: number | undefined;
  function reset() {
    last = undefined;
    rule.reset();
  }
  return {
    reset,
    update(sample) {
      if (!isTracked(sample.value)) {
        reset();
        return false;
      }
      if (last !== undefined && sample.timestamp - last > maxGapMs) reset();
      last = sample.timestamp;
      return rule.update(sample);
    },
  };
}
