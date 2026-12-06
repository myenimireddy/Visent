# Visent

**See. Sense. React.**

Visent is a browser-first TypeScript SDK that turns local camera observations into programmable events. The SDK has no runtime package dependencies. Its React playground provides motion detection, single-arm curl counting, and deterministic replay.

## Try the playground

Use Node.js 24.

```sh
npm ci
npm run dev
```

Open the localhost URL Vite prints. The setup command downloads the pinned MediaPipe model and copies the WebAssembly files from the installed MediaPipe package. At runtime, the playground serves those files from the same origin and processes camera frames in the browser.

- **Motion** — Click **Start camera**, allow permission, and wait for **Live**. Wave an arm, then hold still. The event log should show `motion.started` and then `motion.ended`. Click **Stop** and check that the camera indicator goes off.
- **Bicep curls** — Select the arm you intend to curl. Keep that shoulder, elbow, and wrist in view. Start with your arm extended, flex it, and return to extension. The counter confirms each endpoint for 100 ms and increments once after you return to extension. Follow the live prompt to see which angle the counter needs next. If your full movement misses 145° at the bottom or 80° at the top, stop and try the **Shorter** range (135° and 95°). If you see **Tracking lost**, turn sideways with the selected arm closest to the camera and keep the whole arm in view. A brief dropout under 250 ms may recover within the rep; a longer loss resets it.
- **Replay** — Click **Replay example** in either mode to try the rules without camera access. After a camera session ends, use **Replay recording** or **Export JSON**. **Import JSON** replays the recording using its original timestamps. Recorded events show their original capture date and time in your browser’s time zone, alongside the source timestamp. Recordings contain numerical observations and timestamps, with a limit of 18,000 observations per session.

For static deployment, run `npm run build:playground` and serve `dist-playground/` over HTTPS.

## Use the SDK

Create a typed pipeline from a source, a detector, and a processor. This example runs in Node or a browser and prints a start event at 100 ms and an end event at 200 ms.

```ts
import { createMotionScoreProcessor, Engine, passthrough, replay } from 'visent';

const engine = new Engine({
  source: replay([
    { timestamp: 0, value: 0 },
    { timestamp: 100, value: 0.09 },
    { timestamp: 200, value: 0.005 },
  ]),
  createDetector: passthrough<number>,
  createProcessor: createMotionScoreProcessor,
});

engine.on('motion.started', event => console.log(event));
engine.on('motion.ended', event => console.log(event));
await engine.start();
```

For browser camera input, provide an HTML `<video>` and optionally a `<button id="stop">` to cancel the run. Handle permission or processing errors where you call this code.

```ts
import { camera, createMotionScoreProcessor, createVideoMotionDetector, Engine } from 'visent';

const video = document.querySelector('video')!;
const engine = new Engine({
  source: camera({ video }),
  createDetector: createVideoMotionDetector,
  createProcessor: () => createMotionScoreProcessor({ activation: 0.035, deactivation: 0.015 }),
});

const unsubscribe = engine.on('motion.started', event => console.log(event.timestamp));
const stop = () => { void engine.stop(); };
const button = document.querySelector<HTMLButtonElement>('#stop');
button?.addEventListener('click', stop);
try {
  await engine.start();
} finally {
  button?.removeEventListener('click', stop);
  unsubscribe();
}
```

- The engine consumes observations in source order. Timestamps are finite, nondecreasing milliseconds from the source timeline. Replay runs as fast as the consumer can process it and preserves the original timestamps.
- The camera registers for the next presented frame when the consumer is ready. Frames presented while a detector is busy are skipped. Read the supplied video frame synchronously or copy it before awaiting asynchronous work.
- `start()` settles after source exhaustion or cancellation and cleanup. Repeated starts share the active run. A later run gets fresh detector and processor instances and keeps existing subscriptions. Sources and detectors must settle pending work when their abort signal fires. Put source cleanup in the iterator's `finally` block and detector cleanup in `dispose()`.
- `record(process, save)` captures observations before they become events. `sustained`, `sequence`, and `resetOnTrackingLoss` compose timestamp-based rules. The curl processor uses an extended → flexed → extended sequence and clears pending repetitions on missing landmarks or gaps over 500 ms.
- `createCurlProcessor` takes elbow angles in degrees or `null` for tracking loss. See [the MediaPipe adapter](https://github.com/myenimireddy/Visent/blob/main/playground/pose.ts) for one way to produce those observations. The playground tracks one person and one selected arm.

### Browser requirements

Live capture requires a secure context (HTTPS or localhost), camera permission, `getUserMedia`, `requestVideoFrameCallback`, `AbortSignal.any`, and Canvas 2D. The pose demo also requires WebAssembly and the capabilities listed in [MediaPipe’s web setup guide](https://developers.google.com/edge/mediapipe/solutions/setup_web). The browser suite verifies Chromium. Firefox and Safari have no CI coverage in this release.

## Verify and contribute

Open an issue with acceptance criteria, branch from `main`, and open a pull request linked to the issue. Run the checks and review the diff before merging.

```sh
npm run typecheck
npm run coverage
npm run build
npm run verify:package
npm run build:playground
npx playwright install chromium --only-shell
npm run test:browser
npm run benchmark
```

The pack check installs the generated tarball in a clean consuming project and exercises its JavaScript and TypeScript exports. Package contents are the compiled SDK, API declarations, README, and license. For the labeled video cases, benchmark methodology, and results, see [validation notes](https://github.com/myenimireddy/Visent/blob/main/docs/validation.md).
