import os from 'node:os';
import { createCurlProcessor, createFrameDifferencer, Engine, passthrough, replay } from 'visent';

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: +sorted[Math.floor(sorted.length * 0.5)].toFixed(3),
    p95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(3),
  };
}

const width = 160;
const height = 120;
const frames = [0, 255].map(value => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(value) }));
const detector = createFrameDifferencer();
const signal = new AbortController().signal;
const frameMs = [];
for (let index = 0; index < 360; index++) {
  const start = performance.now();
  detector.detect({ timestamp: index * 33, value: frames[index % frames.length] }, signal);
  if (index >= 60) frameMs.push(performance.now() - start);
}

const samples = Array.from({ length: 100_000 }, (_, index) => ({
  timestamp: index * 100,
  value: [170, 100, 40, 100][index % 4],
}));
const engine = new Engine({ source: replay(samples), createDetector: passthrough, createProcessor: createCurlProcessor });
let repetitions = 0;
engine.on('rep.completed', () => { repetitions++; });
await engine.start();
repetitions = 0;
const start = performance.now();
await engine.start();
const elapsedMs = performance.now() - start;

console.log(JSON.stringify({
  node: process.version,
  platform: `${process.platform}/${process.arch}`,
  cpu: os.cpus()[0].model,
  frameDifferencing: { width, height, measuredFrames: frameMs.length, ...summarize(frameMs) },
  curlReplay: { observations: samples.length, repetitions, elapsedMs: +elapsedMs.toFixed(2) },
}, null, 2));
