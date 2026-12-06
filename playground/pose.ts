import type { ImageSource } from '@mediapipe/tasks-vision';
import type { Arm, Detector } from '../src/index.js';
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
      const landmarks = pose.detectForVideo(value, timestamp).worldLandmarks[0];
      return landmarks ? elbowAngle(landmarks, arm) : null;
    },
    dispose: () => pose.close(),
  };
}
