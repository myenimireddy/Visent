# Validation

## Curl video cases

The Chromium test samples the public-domain CDC video *Muscle Strengthening at Home – Bicep Curls* every 100 ms. It crops the 320 × 240 footage to x = 145–274 to isolate the demonstrator, uses her right arm, and sends MediaPipe world-landmark angles to the SDK. The setup script verifies the SHA-256 checksums of the source video and Lite model. [CDC footage and attribution](https://commons.wikimedia.org/wiki/File:Muscle_Strengthening_at_Home_-_Bicep_Curls.webm).

| Case | Source time | Expected |
| --- | --- | --- |
| Two complete curls with holds at the top | 47.0–61.5 s | Two completions, in 53.2–54.0 s and 59.3–60.0 s |
| Partial lift | 47.0–50.3 s | Zero completions |
| Flexed hold with no return | 47.0–52.2 s | Zero completions |
| Tracking loss before return | 47.0–55.5 s with black frames at 51.4–52.8 s | Model reports tracking loss and the interrupted curl does not count |

The completion windows were labeled visually. The cases share footage from one demonstrator and one camera angle. Unit replay also covers partial extension, mid-rep entry, repeated counts, invalid angles, and gaps in tracking.

## Benchmarks

Measured on macOS arm64 with an Apple M4 and Node.js 24.0.0. These measurements exclude camera capture and display costs.

| Workload | Sample | Result |
| --- | --- | --- |
| Luminance frame differencing | 300 frames at 160 × 120 after 60 warm-up frames | 0.041 ms median, 0.047 ms p95 |
| Curl rules and engine replay | 100,000 observations and 24,999 events after one warm-up run | 21.05 ms total |
| MediaPipe Lite and elbow-angle extraction | Chromium 159 headless, CPU delegate, 136 cropped frames after 10 warm-up frames | 10.4 ms median, 11.2 ms p95 |

Run `npm run benchmark` to reproduce the Node measurements. `npm run test:browser -- browser-test/curls.spec.ts` prints median and p95 CPU inference durations for the Chromium video run. This measurement excludes file decoding, seeking, and cropping and includes elbow-angle extraction.
