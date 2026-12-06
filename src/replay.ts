import type { Detector, EventDetails, EventProcessor, Sample, Source } from './contracts.js';

export function replay<Value>(samples: Iterable<Sample<Value>>): Source<Value> {
  return async function* (signal) {
    for (const sample of samples) {
      if (signal.aborted) return;
      yield sample;
    }
  };
}

export function passthrough<Value>(): Detector<Value, Value> {
  return { detect: sample => sample.value };
}

/** Records observations at the processor boundary, before rules produce events. */
export function record<Value, Details extends EventDetails>(
  process: EventProcessor<Value, Details>,
  save: (sample: Sample<Value>) => void,
): EventProcessor<Value, Details> {
  return sample => {
    save(sample);
    return process(sample);
  };
}
