# Visent

**See. Sense. React.**

Visent is a browser-first TypeScript SDK for turning local camera observations into programmable events. Development starts with a framework-independent engine and a simulated motion pipeline.

## Run the foundation

With Node.js 24, install dependencies and run the same checks as CI.

```sh
npm ci
npm run typecheck
npm run coverage
npm run build
```

## Subscribe to motion events

This example uses simulated input and emits a start event at 100 ms and an end event at 200 ms.

```ts
import { Engine, createMotionProcessor } from 'visent';

const engine = new Engine({
  source: async function* () {
    yield { timestamp: 0, value: false };
    yield { timestamp: 100, value: true };
    yield { timestamp: 200, value: false };
  },
  createDetector: () => ({
    detect: (sample) => sample.value,
  }),
  createProcessor: createMotionProcessor,
});

const unsubscribe = engine.on('motion.started', event => console.log(event));
engine.on('motion.ended', event => console.log(event));
await engine.start();
unsubscribe();
```

`start()` resolves when the source ends and cleanup completes. Call `stop()` to cancel an active run and await the same completion. Repeated starts during an active run share that run. A later run creates fresh detector and processor instances and keeps existing subscriptions.

Sources and detectors must settle pending work when the abort signal fires. Put source cleanup in the iterator's `finally` block and release detector resources in `dispose()`. A run rejects if processing, a synchronous listener, or cleanup fails. Event timestamps come from the source, and processors receive observations in source order.

## Contributing

Open an issue describing the behavior and acceptance criteria. Branch from `main`, add tests for behavior changes, and open a pull request linked to the issue. Run the verification commands above and review the diff before merging.

The browser camera, frame differencing, replay tooling, reactive rules, and curl-counting demo are later roadmap milestones.
