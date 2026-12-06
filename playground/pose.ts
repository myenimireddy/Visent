/// <reference types="vite/client" />

import type { ImageSource } from '@mediapipe/tasks-vision';
import type { Arm, Detector, Landmark } from '../src/index.js';
import { elbowAngle } from '../src/index.js';

export async function createPoseDetector<Input extends ImageSource = HTMLVideoElement>(arm: Arm, base = import.meta.env.BASE_URL):
Promise<Required<Detector<Input, number | null>>> {
  const { FilesetResolver, PoseLandmarker } = await import('@mediapipe/tasks-vision');
  const root = new URL('pose/', new URL(base, location.href));
  const files = await FilesetResolver.forVisionTasks(new URL('wasm', root).href);
  const pose = await PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: new URL('pose_landmarker_lite.task', root).href, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numPoses: 1,
  });
  return {
    detect({ value, timestamp }) {
      const result = pose.detectForVideo(value, timestamp);
      const width = value instanceof HTMLVideoElement ? value.videoWidth : Number(Reflect.get(value, 'width'));
      const height = value instanceof HTMLVideoElement ? value.videoHeight : Number(Reflect.get(value, 'height'));
      return poseElbowAngle(result.worldLandmarks[0], result.landmarks[0], arm, width / height);
    },
    dispose: () => pose.close(),
  };
}


export function poseElbowAngle(
  world: readonly Landmark[] | undefined,
  image: readonly Landmark[] | undefined,
  arm: Arm,
  aspectRatio: number,
): number | null {
  const angle = world ? elbowAngle(world, arm) : null;
  if (angle !== null) return angle;
  if (!image || !(aspectRatio > 0 && Number.isFinite(aspectRatio))) return null;

  // An image-plane estimate is useful when the selected arm faces the camera side-on.
  return elbowAngle(image.map(point => ({ ...point, x: point.x * aspectRatio, z: 0 })), arm, 0.5);
}
