/** Milliseconds on the source timeline. Values must be finite and nondecreasing. */
export interface Sample<Value> {
  readonly timestamp: number;
  readonly value: Value;
}

/** Release run resources when iteration closes and unblock pending reads on abort. */
export type Source<Input> = (signal: AbortSignal) => AsyncIterable<Sample<Input>>;

export interface Detector<Input, Observation> {
  /** Resolve promptly on abort. An undefined result means there is no observation. */
  detect(input: Sample<Input>, signal: AbortSignal):
    Observation | undefined | Promise<Observation | undefined>;
  dispose?(): void | Promise<void>;
}

export interface EventDetails {
  readonly type: string;
}

export type VisentEvent<Details extends EventDetails> = Readonly<
  Details & { timestamp: number }
>;

export type EventProcessor<Observation, Details extends EventDetails> =
  (observation: Sample<Observation>) => readonly Details[];

export interface EngineOptions<Input, Observation, Details extends EventDetails> {
  source: Source<Input>;
  createDetector: () => Detector<Input, Observation>;
  createProcessor: () => EventProcessor<Observation, Details>;
}
