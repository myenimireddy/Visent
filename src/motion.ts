import type { EventProcessor } from './contracts.js';

export type MotionEvent = { readonly type: 'motion.started' } | { readonly type: 'motion.ended' };

/** Converts boolean motion observations into transitions for one run. */
export function createMotionProcessor(): EventProcessor<boolean, MotionEvent> {
  let moving = false;
  return ({ value }) => {
    if (value === moving) return [];

    moving = value;
    return [{ type: moving ? 'motion.started' : 'motion.ended' }];
  };
}
