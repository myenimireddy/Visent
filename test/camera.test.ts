import { afterEach, expect, it, vi } from 'vitest';
import { camera } from '../src/index.js';

afterEach(() => vi.unstubAllGlobals());

function fixture({ tracks = 1, ended = false } = {}) {
  const track = Object.assign(new EventTarget(), { readyState: ended ? 'ended' : 'live', stop: vi.fn() });
  const stream = { getTracks: () => [track], getVideoTracks: () => tracks ? [track] : [] };
  const callbacks = new Map<number, VideoFrameRequestCallback>();
  let id = 0;
  const video = {
    srcObject: null as object | null,
    muted: false,
    playsInline: false,
    play: vi.fn(async () => {}),
    pause: vi.fn(),
    requestVideoFrameCallback: vi.fn((callback: VideoFrameRequestCallback) => {
      callbacks.set(++id, callback);
      return id;
    }),
    cancelVideoFrameCallback: vi.fn((key: number) => { callbacks.delete(key); }),
  };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  const controller = new AbortController();
  const source = camera({ video: video as unknown as HTMLVideoElement, constraints: { facingMode: 'user' } });
  const iterator = source(controller.signal)[Symbol.asyncIterator]();

  async function frame(mediaTime: number) {
    await vi.waitFor(() => expect(callbacks.size).toBe(1), { interval: 1 });
    const entry = callbacks.entries().next().value!;
    callbacks.delete(entry[0]);
    entry[1](0, { mediaTime } as VideoFrameCallbackMetadata);
  }

  return { track, stream, video, getUserMedia, controller, iterator, callbacks, frame };
}

it('requests camera only on iteration, skips duplicate and stale media times, and queues zero idle frames', async () => {
  const { iterator, frame, getUserMedia, video, callbacks, track } = fixture();
  expect(getUserMedia).not.toHaveBeenCalled();
  const first = iterator.next();
  await frame(0.03);
  expect(await first).toEqual({ value: { timestamp: 30, value: video }, done: false });
  expect(video).toMatchObject({ muted: true, playsInline: true });
  expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: false, video: { facingMode: 'user' } });
  expect(callbacks.size).toBe(0);

  const second = iterator.next();
  await frame(0.03);
  await frame(0.02);
  await frame(0.1);
  expect(await second).toEqual({ value: { timestamp: 100, value: video }, done: false });
  await iterator.return?.();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(video.pause).toHaveBeenCalledOnce();
  expect(video.srcObject).toBeNull();
});

it('cancels a pending frame and releases a live stream', async () => {
  const { iterator, video, callbacks, controller, track } = fixture();
  const pending = iterator.next();
  await vi.waitFor(() => expect(callbacks.size).toBe(1), { interval: 1 });
  controller.abort();
  expect((await pending).done).toBe(true);
  expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(1);
  expect(callbacks.size).toBe(0);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(video.srcObject).toBeNull();
});

it('finishes when a track ends', async () => {
  const { iterator, callbacks, track, video } = fixture();
  const pending = iterator.next();
  await vi.waitFor(() => expect(callbacks.size).toBe(1), { interval: 1 });
  track.dispatchEvent(new Event('ended'));
  expect((await pending).done).toBe(true);
  expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(1);
  expect(video.srcObject).toBeNull();
});

it.each([{ tracks: 0 }, { ended: true }])('releases a capture without live video tracks %j', async options => {
  const { iterator, video, track } = fixture(options);
  expect((await iterator.next()).done).toBe(true);
  expect(video.play).not.toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalledOnce();
});

it('can abort while the browser is asking for permission and releases a late grant', async () => {
  const { iterator, controller, getUserMedia, stream, track, video } = fixture();
  const grant = Promise.withResolvers<typeof stream>();
  getUserMedia.mockReturnValue(grant.promise);
  const pending = iterator.next();
  controller.abort();
  expect((await pending).done).toBe(true);
  grant.resolve(stream);
  await vi.waitFor(() => expect(track.stop).toHaveBeenCalledOnce(), { interval: 1 });
  expect(video.srcObject).toBeNull();
});

it('propagates permission and playback failures and cleans up acquired tracks', async () => {
  const denied = new Error('permission denied');
  const deniedFixture = fixture();
  deniedFixture.getUserMedia.mockRejectedValue(denied);
  await expect(deniedFixture.iterator.next()).rejects.toBe(denied);

  const playback = new Error('play failed');
  const { iterator, video, track } = fixture();
  video.play.mockRejectedValue(playback);
  await expect(iterator.next()).rejects.toBe(playback);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(video.srcObject).toBeNull();
});

it('skips setup for a cancelled source and checks APIs and video ownership', async () => {
  const { controller, iterator, video, getUserMedia } = fixture();
  controller.abort();
  expect((await iterator.next()).done).toBe(true);
  expect(getUserMedia).not.toHaveBeenCalled();

  const signal = new AbortController().signal;
  const element = video as unknown as HTMLVideoElement;
  async function run(component: HTMLVideoElement) {
    for await (const sample of camera({ video: component })(signal)) return sample;
  }
  vi.stubGlobal('navigator', {});
  await expect(run(element)).rejects.toThrow('secure context');
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  await expect(run({} as HTMLVideoElement)).rejects.toThrow('requestVideoFrameCallback');
  video.srcObject = {};
  await expect(run(element)).rejects.toThrow('already in use');
});

it('uses default dimensions and stops when cancelled while the consumer holds a sample', async () => {
  const { frame, controller, video, getUserMedia, track } = fixture();
  const iterator = camera({ video: video as unknown as HTMLVideoElement })(controller.signal)[Symbol.asyncIterator]();
  const first = iterator.next();
  await frame(0.02);
  await first;
  expect(getUserMedia).toHaveBeenCalledWith({ audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 } } });
  controller.abort();
  expect((await iterator.next()).done).toBe(true);
  expect(track.stop).toHaveBeenCalledOnce();
});

it('handles cancellation triggered synchronously during playback setup', async () => {
  const { iterator, video, track, controller } = fixture();
  video.play.mockImplementationOnce(async () => controller.abort());
  expect((await iterator.next()).done).toBe(true);
  expect(video.requestVideoFrameCallback).not.toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalledOnce();
});

it('rejects concurrent sources sharing a video element and releases ownership after cancellation', async () => {
  const { iterator, video, controller, getUserMedia, stream, frame } = fixture();
  const permission = Promise.withResolvers<typeof stream>();
  getUserMedia.mockReturnValueOnce(permission.promise);
  const pending = iterator.next();
  const another = camera({ video: video as unknown as HTMLVideoElement });
  const duplicate = another(new AbortController().signal)[Symbol.asyncIterator]();
  await expect(duplicate.next()).rejects.toThrow('already in use');
  expect(getUserMedia).toHaveBeenCalledOnce();
  controller.abort();
  await pending;
  permission.resolve(stream);
  const resumed = another(new AbortController().signal)[Symbol.asyncIterator]();
  const first = resumed.next();
  await frame(0.1);
  expect((await first).done).toBe(false);
  await resumed.return?.();
});
