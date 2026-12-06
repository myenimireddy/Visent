import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCurlProcessor, createFrameDifferencer, createMotionScoreProcessor, createVideoMotionDetector,
  elbowAngle, Engine, passthrough, record, replay, resetOnTrackingLoss, sequence, sustained,
} from '../src/index.js';
import type { Landmark, Sample } from '../src/index.js';

afterEach(() => vi.unstubAllGlobals());

function pixels(width: number, height: number, ...values: number[]): ImageData {
  return { width, height, data: Uint8ClampedArray.from(values.flatMap(value => [value, value, value, 255])) } as ImageData;
}

describe('motion scores and deterministic replay', () => {
  it('calculates changed pixel fractions and re-baselines when the input shape changes', async () => {
    const detector = createFrameDifferencer();
    const signal = new AbortController().signal;
    const detect = (value: ImageData) => detector.detect({ timestamp: 0, value }, signal);
    expect(await detect(pixels(2, 1, 0, 0))).toBeUndefined();
    expect(await detect(pixels(2, 1, 24, 255))).toBe(0.5);
    expect(await detect(pixels(1, 2, 0, 0))).toBeUndefined();
    expect(await detect(pixels(1, 1, 255))).toBeUndefined();
    expect(() => createFrameDifferencer(256)).toThrow(RangeError);
    expect(() => createFrameDifferencer(-1)).toThrow(RangeError);
  });

  it('samples video through a downscaled canvas and handles unavailable contexts', async () => {
    const context = {
      drawImage: vi.fn(),
      getImageData: vi.fn().mockReturnValueOnce(pixels(1, 1, 0)).mockReturnValueOnce(pixels(1, 1, 255)),
    };
    const canvas = { width: 0, height: 0, getContext: vi.fn(() => context) };
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
    const detector = createVideoMotionDetector(1, 1);
    const signal = new AbortController().signal;
    const video = {} as HTMLVideoElement;
    expect(await detector.detect({ timestamp: 0, value: video }, signal)).toBeUndefined();
    expect(await detector.detect({ timestamp: 1, value: video }, signal)).toBe(1);
    expect(context.drawImage).toHaveBeenCalledWith(video, 0, 0, 1, 1);
    expect(canvas.getContext).toHaveBeenCalledWith('2d', { willReadFrequently: true });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    expect(() => createVideoMotionDetector()).toThrow('2D canvas');
  });

  it('uses separate activation and deactivation thresholds and preserves replay timestamps', async () => {
    const scores = [0.02, 0.05, 0.04, 0.022, 0.02, 0.04, 0.05];
    const samples = scores.map((value, timestamp) => ({ timestamp, value }));
    const recorded: Sample<number>[] = [];
    const started = vi.fn();
    const ended = vi.fn();
    const engine = new Engine({
      source: replay(samples),
      createDetector: passthrough<number>,
      createProcessor: () => record(createMotionScoreProcessor({ activation: 0.05, deactivation: 0.02 }),
        sample => recorded.push(sample)),
    });
    engine.on('motion.started', started);
    engine.on('motion.ended', ended);
    await engine.start();

    expect(recorded).toEqual(samples);
    expect(started.mock.calls.flat()).toEqual([
      { timestamp: 1, type: 'motion.started' }, { timestamp: 6, type: 'motion.started' },
    ]);
    expect(ended).toHaveBeenCalledExactlyOnceWith({ timestamp: 4, type: 'motion.ended' });
    expect(createMotionScoreProcessor()(samples[1]!)).toHaveLength(1);
    expect(() => createMotionScoreProcessor({ deactivation: -1 })).toThrow(RangeError);
    expect(() => createMotionScoreProcessor({ activation: 0.02, deactivation: 0.02 })).toThrow(RangeError);
    expect(() => createMotionScoreProcessor({ activation: 2 })).toThrow(RangeError);
  });

  it('stops replay when the caller aborts', async () => {
    const controller = new AbortController();
    const samples = [{ timestamp: 0, value: 1 }, { timestamp: 1, value: 2 }];
    const seen: number[] = [];
    for await (const sample of replay(samples)(controller.signal)) {
      seen.push(sample.value);
      controller.abort();
    }
    expect(seen).toEqual([1]);
  });
});

describe('timestamp rules', () => {
  it('fires sustained conditions once, re-arms on false and supports immediate matches', () => {
    const rule = sustained<boolean>(Boolean, 100);
    const samples = [[0, true], [99, true], [100, true], [300, true], [310, false], [400, true], [500, true]] as const;
    expect(samples.map(([timestamp, value]) => rule.update({ timestamp, value })))
      .toEqual([false, false, true, false, false, false, true]);
    rule.reset();
    expect(rule.update({ timestamp: 600, value: true })).toBe(false);
    expect(sustained<boolean>(Boolean, 0).update({ timestamp: 0, value: true })).toBe(true);
    expect(() => sustained(Boolean, NaN)).toThrow(RangeError);
    expect(() => sustained(Boolean, -1)).toThrow(RangeError);
  });

  it('restarts timed-out sequences and advances only one state per sample', () => {
    const rule = sequence<number>({ steps: [n => n === 0, n => n === 1], timeoutMs: 10 });
    const samples = [[0, 1], [1, 0], [12, 1], [13, 0], [23, 1], [24, 1]] as const;
    expect(samples.map(([timestamp, value]) => rule.update({ timestamp, value })))
      .toEqual([false, false, false, false, true, false]);
    const overlapping = sequence<number>({ steps: [n => n === 1, n => n > 0], overlap: true });
    expect([1, 2, 2, 1, 1, 1].map((value, timestamp) => overlapping.update({ timestamp, value })))
      .toEqual([false, true, false, false, true, true]);
    expect(() => sequence({ steps: [Boolean] })).toThrow(RangeError);
    expect(() => sequence({ steps: [Boolean, Boolean], timeoutMs: 0 })).toThrow(RangeError);
    expect(() => resetOnTrackingLoss(rule, Boolean, 0)).toThrow(RangeError);
  });
});

describe('curl validation', () => {
  it.each([
    { name: 'full repetitions with a hold', observed: [170, 43, 45, 45, 110, 168, 45, 165], completed: [500, 700] },
    { name: 'partial flexion and extension', observed: [166, 95, 170, 40, 140], completed: [] },
    { name: 'mid-motion entry', observed: [50, 160, 49, 164], completed: [300] },
    { name: 'tracking loss on return', observed: [170, 43, null, 168, 45, 169], completed: [500] },
    { name: 'invalid angles', observed: [180, 0, Infinity, 175, -1, 178, 181], completed: [] },
  ])('counts $name during replay', async ({ observed, completed }) => {
    const engine = new Engine({
      source: replay(observed.map((value, index) => ({ value, timestamp: index * 100 }))),
      createDetector: passthrough<number | null>,
      createProcessor: () => createCurlProcessor({ arm: 'left' }),
    });
    const callback = vi.fn();
    engine.on('rep.completed', callback);
    await engine.start();
    expect(callback.mock.calls.flat()).toEqual(completed.map((timestamp, index) =>
      ({ type: 'rep.completed', count: index + 1, arm: 'left', timestamp })));
  });

  it('resets on a timestamp gap and validates configurable boundaries', () => {
    const process = createCurlProcessor({ maxGapMs: 400, extended: 155, flexed: 55 });
    expect([155, 55, 155, 55, 155].flatMap((value, index) =>
      process({ timestamp: [0, 100, 501, 600, 1000][index]!, value })))
      .toEqual([{ type: 'rep.completed', count: 1, arm: 'right' }]);
    expect(() => createCurlProcessor({ flexed: -1 })).toThrow(RangeError);
    expect(() => createCurlProcessor({ flexed: 160 })).toThrow(RangeError);
    expect(() => createCurlProcessor({ extended: 181 })).toThrow(RangeError);
  });

  it('derives the selected 3D elbow angle and treats missing or unreliable positions as loss', () => {
    const points: Landmark[] = [];
    points[11] = { x: 1, y: 0, z: 0, visibility: 1 };
    points[13] = { x: 0, y: 0, z: 0, visibility: 1 };
    points[15] = { x: 0, y: 0, z: 1, visibility: 1 };
    expect(elbowAngle(points, 'left')).toBe(90);
    expect(elbowAngle(points, 'right')).toBeNull();
    points[12] = points[11];
    expect(elbowAngle(points, 'right')).toBeNull();
    points[14] = points[13];
    expect(elbowAngle(points, 'right')).toBeNull();
    points[16] = { x: -1, y: 0, z: 0, visibility: 0.4 };
    expect(elbowAngle(points, 'right')).toBeNull();
    expect(elbowAngle(points, 'right', 0.3)).toBe(180);
    points[16] = { ...points[14] };
    expect(elbowAngle(points, 'right')).toBeNull();
    points[16] = { x: 0, y: 0, z: Infinity, visibility: 1 };
    expect(elbowAngle(points, 'right')).toBeNull();
  });
});

it('reports curl progress from the same sequence that counts reps', () => {
  const onPhase = vi.fn();
  const process = createCurlProcessor({ extended: 135, flexed: 95, onPhase });
  const events = [120, 140, 105, 90, null, 139, 89, 140].flatMap((value, index) =>
    process({ timestamp: index * 100, value }));
  expect(onPhase.mock.calls.flat()).toEqual([
    'extend', 'curl', 'curl', 'lower', 'tracking-lost', 'curl', 'lower', 'curl',
  ]);
  expect(events).toEqual([{ type: 'rep.completed', count: 1, arm: 'right' }]);
});

it('preserves a curl across a brief loss and resets when the grace period expires', () => {
  const progress = vi.fn();
  const process = createCurlProcessor({ trackingGraceMs: 250, onPhase: progress });
  const samples = [
    [0, 155], [100, 75], [120, null], [210, null], [260, 155],
    [300, 75], [320, null], [570, null], [600, 155],
    [650, 75], [670, null], [920, 155],
  ] as const;
  expect(samples.flatMap(([timestamp, value]) => process({ timestamp, value }))).toEqual([
    { type: 'rep.completed', count: 1, arm: 'right' },
  ]);
  expect(progress).toHaveBeenCalledWith('tracking-lost');
  expect(progress).toHaveBeenLastCalledWith('curl');
  expect(() => createCurlProcessor({ trackingGraceMs: NaN })).toThrow(RangeError);
  expect(() => createCurlProcessor({ trackingGraceMs: -1 })).toThrow(RangeError);
  expect(() => createCurlProcessor({ trackingGraceMs: 501 })).toThrow(RangeError);
});

it('resets the generic rule when observations explicitly lose tracking', () => {
  const rule = resetOnTrackingLoss(sustained<number>(() => true, 100), value => value !== 0, 500);
  expect([1, 0, 1].map((value, index) => rule.update({ timestamp: index * 100, value })))
    .toEqual([false, false, false]);
});

it('ignores brief angle reversals and counts once after a stable return to extension', () => {
  const process = createCurlProcessor({ confirmationMs: 100 });
  const samples = [
    [0, 160], [100, 160],
    [180, 75], [220, 75], [240, 103],
    [310, 72], [410, 72],
    [450, 155], [490, 155], [510, 76],
    [600, 155], [700, 155],
    [730, 77], [770, 77], [800, 155], [900, 155],
  ] as const;
  const events = samples.flatMap(([timestamp, value]) =>
    process({ timestamp, value }).map(event => ({ ...event, timestamp })));
  expect(events).toEqual([{ type: 'rep.completed', count: 1, arm: 'right', timestamp: 700 }]);
});

it('does not combine endpoint confirmation time across a tracking dropout', () => {
  const process = createCurlProcessor({ trackingGraceMs: 250, confirmationMs: 100 });
  const samples = [[0, 150], [100, 150], [150, 75], [220, null], [270, 75], [370, 150], [470, 150]] as const;
  expect(samples.flatMap(([timestamp, value]) => process({ timestamp, value }))).toEqual([]);
});
