import type { EngineOptions, EventDetails, VisentEvent } from './contracts.js';

export class Engine<Input, Observation, Details extends EventDetails> {
  private readonly listeners = new Set<(event: VisentEvent<Details>) => void>();
  private active?: { controller: AbortController; done: Promise<void> };

  constructor(private readonly options: EngineOptions<Input, Observation, Details>) {}

  on<Type extends Details['type']>(
    type: Type,
    listener: (event: VisentEvent<Details & { type: Type }>) => void,
  ): () => void {
    const subscription = (event: VisentEvent<Details>) => {
      if (event.type === type) {
        listener(event as VisentEvent<Details & { type: Type }>);
      }
    };
    this.listeners.add(subscription);
    return () => { this.listeners.delete(subscription); };
  }

  /** Waits for source exhaustion or stop, including cleanup. */
  start(): Promise<void> {
    if (this.active) return this.active.done;

    const controller = new AbortController();
    const done = Promise.resolve()
      .then(() => this.run(controller.signal))
      .finally(() => { this.active = undefined; });
    this.active = { controller, done };
    return done;
  }

  stop(): Promise<void> {
    const active = this.active;
    if (!active) return Promise.resolve();

    active.controller.abort();
    return active.done;
  }

  private async run(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;

    const detector = this.options.createDetector();
    const failures: unknown[] = [];
    try {
      const process = this.options.createProcessor();
      let previousTimestamp = -Infinity;

      for await (const input of this.options.source(signal)) {
        if (signal.aborted) break;

        const { timestamp } = input;
        if (!Number.isFinite(timestamp) || timestamp < previousTimestamp) {
          throw new RangeError('Source timestamps must be finite and nondecreasing');
        }
        previousTimestamp = timestamp;
        const observation = await detector.detect(input, signal);
        if (signal.aborted) break;
        if (observation === undefined) continue;

        for (const details of process({ timestamp, value: observation })) {
          if (signal.aborted) break;
          const event = { ...details, timestamp };
          for (const listener of [...this.listeners]) listener(event);
        }
        if (signal.aborted) break;
      }
    } catch (error) {
      failures.push(error);
    }

    try {
      await detector.dispose?.();
    } catch (error) {
      failures.push(error);
    }

    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Engine run and cleanup failed');
  }
}
