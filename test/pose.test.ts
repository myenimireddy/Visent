import { expect, it } from 'vitest';
import { poseElbowAngle } from '../playground/pose.js';
import type { Landmark } from '../src/index.js';

it('prefers 3D and uses aspect-corrected 2D only when needed', () => {
  const image: Landmark[] = [];
  image[12] = { x: 0.25, y: 0, z: 0.3, visibility: 0.56 };
  image[14] = { x: 0, y: 0, z: 0.4, visibility: 0.56 };
  image[16] = { x: 0.25, y: 0.5, z: -0.6, visibility: 0.56 };
  const world = image.map(point => ({ ...point, visibility: 0.9 }));
  expect(poseElbowAngle(world, image, 'right', 2)).not.toBeCloseTo(45);
  expect(poseElbowAngle(undefined, image, 'right', 2)).toBeCloseTo(45);
  expect(poseElbowAngle(image, image, 'right', 2)).toBeCloseTo(45);
  expect(poseElbowAngle(undefined, image, 'left', 2)).toBeNull();
  expect(poseElbowAngle(undefined, image, 'right', Infinity)).toBeNull();
  expect(poseElbowAngle(undefined, undefined, 'right', 2)).toBeNull();
});
