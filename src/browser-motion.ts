import type { Detector, EventProcessor } from './contracts.js';
import { createMotionProcessor } from './motion.js';
import type { MotionEvent } from './motion.js';

export interface MotionThresholds {
  readonly activation?: number;
  readonly deactivation?: number;
}

/** Scores are fractions of pixels that changed beyond the per-pixel noise floor. */
export function createMotionScoreProcessor({
  activation = 0.035,
  deactivation = 0.015,
}: MotionThresholds = {}): EventProcessor<number, MotionEvent> {
  if (!(0 <= deactivation && deactivation < activation && activation <= 1)) {
    throw new RangeError('Motion thresholds must satisfy 0 <= deactivation < activation <= 1');
  }

  let moving = false;
  const transition = createMotionProcessor();
  return ({ timestamp, value }) => {
    moving = moving ? value > deactivation : value >= activation;
    return transition({ timestamp, value: moving });
  };
}

export function createFrameDifferencer(noiseFloor = 24): Detector<ImageData, number> {
  if (!(noiseFloor >= 0 && noiseFloor <= 255)) {
    throw new RangeError('The noise floor must be between 0 and 255');
  }
  let previous: Uint8Array | undefined;
  let previousWidth = 0;
  return {
    detect({ value: { data, width, height } }) {
      const luminance = new Uint8Array(width * height);
      const comparable = previous?.length === luminance.length && previousWidth === width;
      let changed = 0;
      for (let pixel = 0; pixel < luminance.length; pixel++) {
        const offset = pixel * 4;
        const light = (77 * data[offset]! + 150 * data[offset + 1]! + 29 * data[offset + 2]!) >> 8;
        luminance[pixel] = light;
        if (comparable && Math.abs(light - previous![pixel]!) > noiseFloor) changed++;
      }
      previous = luminance;
      previousWidth = width;
      return comparable ? changed / luminance.length : undefined;
    },
  };
}

export function createVideoMotionDetector(width = 160, height = 120): Detector<HTMLVideoElement, number> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('A 2D canvas context is required for motion detection');

  const differencer = createFrameDifferencer();
  return {
    detect({ timestamp, value }, signal) {
      context.drawImage(value, 0, 0, width, height);
      return differencer.detect({ timestamp, value: context.getImageData(0, 0, width, height) }, signal);
    },
  };
}
