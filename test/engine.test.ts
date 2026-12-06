import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Engine, createMotionProcessor } from '../src/index.js';
import type { EngineOptions, MotionEvent, VisentEvent } from '../src/index.js';

type Options = EngineOptions<number, boolean, MotionEvent>;

function fixture(values = [0, 0, 1, 1, -1, 0, 0]) {
  const release = vi.fn();
  const dispose = vi.fn();
  const detect = vi.fn(({ value }: { value: number }) => value < 0 ? undefined : value === 1);
  const source: Options['source'] = async function* () {
    try {
      for (const [index, value] of values.entries()) {
        yield { timestamp: 100 + index * 17, value };
      }
    } finally {
      release();
    }
  };

  const options: Options = { source, createDetector: () => ({ detect, dispose }), createProcessor: createMotionProcessor };
  return { options, release, detect, dispose };
}

describe('Engine', () => {
  it('processes simulated motion end to end with source timestamps and releases resources', async () => {
    const { options, release, detect, dispose } = fixture();
    const engine = new Engine(options);
    const events: VisentEvent<MotionEvent>[] = [];
    engine.on('motion.started', event => {
      expectTypeOf(event.type).toEqualTypeOf<'motion.started'>();
      events.push(event);
    });
    engine.on('motion.ended', event => {
      events.push(event);
      void engine.stop();
    });
    const done = engine.start();
    expect(engine.start()).toBe(done);
    await done;

    expect(events).toEqual([
      { type: 'motion.started', timestamp: 134 },
      { type: 'motion.ended', timestamp: 185 },
    ]);
    expect(detect).toHaveBeenCalledTimes(6);
    expect(release).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    await engine.stop();
  });

  it('restarts with fresh state and supports independent subscriptions', async () => {
    const { options, dispose } = fixture([1]);
    const engine = new Engine(options);
    const listener = vi.fn();
    const unsubscribe = engine.on('motion.started', listener);
    engine.on('motion.started', listener);
    await engine.start();
    unsubscribe();
    unsubscribe();
    await engine.start();

    expect(listener).toHaveBeenCalledTimes(3);
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('can stop before acquiring resources', async () => {
    const { options, detect, dispose } = fixture();
    const engine = new Engine(options);
    const done = engine.start();
    expect(engine.stop()).toBe(done);
    await done;

    expect(detect).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
  });

  it('drops a pending detector result after stop and waits for disposal', async () => {
    const { options, release } = fixture([1]);
    const detecting = Promise.withResolvers<void>();
    const detection = Promise.withResolvers<boolean>();
    const cleaning = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    const engine = new Engine({
      ...options,
      createDetector: () => ({
        detect: (_, signal) => {
          signal.addEventListener('abort', () => detection.resolve(true), { once: true });
          detecting.resolve();
          return detection.promise;
        },
        dispose: () => {
          cleaning.resolve();
          return cleanup.promise;
        },
      }),
    });
    const listener = vi.fn();
    engine.on('motion.started', listener);
    const done = engine.start();
    const finished = vi.fn();
    void done.then(finished);
    await detecting.promise;
    expect(engine.stop()).toBe(done);
    await cleaning.promise;

    expect(release).toHaveBeenCalledOnce();
    expect(finished).not.toHaveBeenCalled();
    cleanup.resolve();
    await done;
    expect(listener).not.toHaveBeenCalled();
  });

  it('ignores a source sample delivered after abort unblocks the pending read', async () => {
    const { options, detect, release } = fixture();
    const reading = Promise.withResolvers<void>();
    const engine = new Engine({
      ...options,
      source: async function* (signal) {
        try {
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => resolve(), { once: true });
            reading.resolve();
          });
          yield { timestamp: 0, value: 1 };
        } finally {
          release();
        }
      },
    });

    const done = engine.start();
    await reading.promise;
    expect(engine.stop()).toBe(done);
    await done;
    expect(detect).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('supports application events with typed payloads and stops before the next event', async () => {
    type Events = { type: 'rep.completed'; count: number } | { type: 'tracking.lost' };
    const { options } = fixture([1]);
    const engine = new Engine<number, boolean, Events>({
      ...options,
      createProcessor: () => () => [{ type: 'rep.completed', count: 1 }, { type: 'tracking.lost' }],
    });
    const lost = vi.fn();
    engine.on('tracking.lost', lost);
    const completed = vi.fn();
    engine.on('rep.completed', event => {
      expectTypeOf(event.count).toEqualTypeOf<number>();
      completed(event);
      void engine.stop();
    });
    await engine.start();
    expect(completed).toHaveBeenCalledWith({ type: 'rep.completed', count: 1, timestamp: 100 });
    expect(lost).not.toHaveBeenCalled();
  });

  it.each([[NaN], [Infinity], [20, 10]])('rejects invalid timestamps %s', async (...timestamps) => {
    const { options, dispose } = fixture();
    const engine = new Engine({
      ...options,
      source: async function* () {
        for (const timestamp of timestamps) yield { timestamp, value: 1 };
      },
    });
    await expect(engine.start()).rejects.toThrow(RangeError);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('accepts equal timestamps and detectors without disposal', async () => {
    const { options } = fixture();
    const engine = new Engine({
      ...options,
      createDetector: () => ({ detect: ({ value }) => value === 1 }),
      source: async function* () {
        yield { timestamp: 0, value: 1 };
        yield { timestamp: 0, value: 0 };
      },
    });
    const ended = vi.fn();
    engine.on('motion.ended', ended);
    await engine.start();
    expect(ended).toHaveBeenCalledWith({ type: 'motion.ended', timestamp: 0 });
  });

  it.each(['source', 'processor setup', 'detector', 'processor', 'listener', 'cleanup'] as const)(
    'propagates %s failures and still runs detector cleanup',
    async stage => {
      const error = new Error(stage);
      const fail = () => { throw error; };
      const { options, release, detect } = fixture([1]);
      const dispose = vi.fn(stage === 'cleanup' ? async () => fail() : () => {});
      const engine = new Engine({
        source: stage === 'source' ? fail : options.source,
        createDetector: () => ({ detect: stage === 'detector' ? async () => fail() : detect, dispose }),
        createProcessor: stage === 'processor setup' ? fail
          : stage === 'processor' ? () => fail : options.createProcessor,
      });
      if (stage === 'listener') engine.on('motion.started', fail);
      await expect(engine.start()).rejects.toBe(error);
      expect(dispose).toHaveBeenCalledOnce();
      if (stage !== 'source' && stage !== 'processor setup') expect(release).toHaveBeenCalledOnce();
    },
  );

  it('allows restarting after detector setup fails', async () => {
    const error = new Error('setup');
    const { options, dispose } = fixture();
    const createDetector = vi.fn(options.createDetector).mockImplementationOnce(() => { throw error; });
    const engine = new Engine({ ...options, createDetector });
    await expect(engine.start()).rejects.toBe(error);
    await engine.start();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reports both processing and detector cleanup failures', async () => {
    const processing = new Error('processing');
    const cleanup = new Error('cleanup');
    const { options } = fixture([1]);
    const engine = new Engine({
      ...options,
      createDetector: () => ({
        detect: () => { throw processing; },
        dispose: () => { throw cleanup; },
      }),
    });
    await expect(engine.start()).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [processing, cleanup],
    });
  });
});
