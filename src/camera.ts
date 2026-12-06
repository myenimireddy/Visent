import type { Source } from './contracts.js';

const activeVideos = new WeakSet<HTMLVideoElement>();

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

async function untilAbort<Value>(signal: AbortSignal, work: Promise<Value>): Promise<Value> {
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([cancelled, work]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export interface CameraOptions {
  readonly video: HTMLVideoElement;
  readonly constraints?: MediaTrackConstraints;
}

/**
 * Yields the next presented camera frame only when the consumer is ready.
 * Read pixels synchronously or copy them before awaiting work in a detector.
 */
export function camera({ video, constraints }: CameraOptions): Source<HTMLVideoElement> {
  return async function* (signal) {
    if (signal.aborted) return;
    if (!navigator.mediaDevices?.getUserMedia || !video.requestVideoFrameCallback) {
      throw new Error('Camera capture requires a secure context and requestVideoFrameCallback');
    }
    if (video.srcObject || activeVideos.has(video)) throw new Error('The camera video element is already in use');

    let stream: MediaStream | undefined;
    let callback: number | undefined;
    const ended = new AbortController();
    const captureSignal = AbortSignal.any([signal, ended.signal]);
    const finish = () => ended.abort();
    activeVideos.add(video);
    try {
      const capture = await untilAbort<MediaStream>(signal, navigator.mediaDevices.getUserMedia({
        audio: false,
        video: constraints ?? { width: { ideal: 640 }, height: { ideal: 480 } },
      }).then(capture => {
        if (signal.aborted) stopTracks(capture);
        return capture;
      }));
      stream = capture;
      signal.throwIfAborted();

      const tracks = capture.getVideoTracks();
      for (const track of tracks) track.addEventListener('ended', finish, { once: true });
      try {
        if (tracks.length === 0 || tracks.every(track => track.readyState === 'ended')) return;
        video.muted = true;
        video.playsInline = true;
        video.srcObject = capture;
        await untilAbort(captureSignal, video.play());

        let previous = -Infinity;
        while (!captureSignal.aborted) {
          const metadata = await untilAbort(captureSignal, new Promise<VideoFrameCallbackMetadata>(resolve => {
            callback = video.requestVideoFrameCallback((_, frame) => {
              callback = undefined;
              resolve(frame);
            });
          }));
          captureSignal.throwIfAborted();
          const timestamp = metadata.mediaTime * 1000;
          if (timestamp <= previous) continue;
          previous = timestamp;
          yield { timestamp, value: video };
        }
      } finally {
        for (const track of tracks) track.removeEventListener('ended', finish);
      }
    } catch (error) {
      if (!captureSignal.aborted) throw error;
    } finally {
      if (callback !== undefined) video.cancelVideoFrameCallback(callback);
      if (stream && video.srcObject === stream) {
        video.pause();
        video.srcObject = null;
      }
      if (stream) stopTracks(stream);
      activeVideos.delete(video);
    }
  };
}
