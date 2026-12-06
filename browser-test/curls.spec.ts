import { expect, test } from '@playwright/test';

test('counts labeled CDC curl segments and clears a pending rep when the subject disappears', async ({ page }) => {
  await page.route('**/cdc-curls.webm', route => route.fulfill({
    path: '.cache/validation/cdc-curls.webm', contentType: 'video/webm',
  }));
  const external: string[] = [];
  page.on('request', request => {
    if (!request.url().startsWith('http://127.0.0.1:4173/') && !request.url().startsWith('blob:')) {
      external.push(request.url());
    }
  });
  await page.goto('/');
  const result = await page.evaluate(async ({ modelPath, corePath }) => {
    const { createPoseDetector } = await import(modelPath) as typeof import('../playground/pose.js');
    const { createCurlProcessor, Engine, passthrough, replay } = await import(corePath) as typeof import('../src/index.js');
    const url = URL.createObjectURL(await (await fetch('/cdc-curls.webm')).blob());
    const video = document.createElement('video');
    const canvas = document.createElement('canvas');
    canvas.width = 130;
    canvas.height = 240;
    const context = canvas.getContext('2d')!;
    video.preload = 'auto';
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(video.error);
      video.src = url;
    });

    async function observe(stop: number, occluded = false) {
      const detector = await createPoseDetector<HTMLCanvasElement>('right');
      const samples: { timestamp: number; value: number | null }[] = [];
      const durations: number[] = [];
      const { signal } = new AbortController();
      try {
        for (let timestamp = 47_000; timestamp <= stop; timestamp += 100) {
          await new Promise<void>(resolve => {
            video.onseeked = () => resolve();
            video.currentTime = timestamp / 1000;
          });
          // Crop out the second person. The blackout simulates leaving the camera view.
          if (occluded && timestamp >= 51_400 && timestamp <= 52_800) {
            context.fillStyle = '#000';
            context.fillRect(0, 0, 130, 240);
          } else {
            context.drawImage(video, 145, 0, 130, 240, 0, 0, 130, 240);
          }
          const start = performance.now();
          const angle = await detector.detect({ timestamp, value: canvas }, signal);
          if (samples.length >= 10) durations.push(performance.now() - start);
          samples.push({ timestamp, value: angle ?? null });
        }
      } finally {
        detector.dispose();
      }
      durations.sort((a, b) => a - b);
      return {
        samples,
        measurements: {
          count: durations.length,
          medianMs: durations[Math.floor(durations.length / 2)],
          p95Ms: durations[Math.floor(durations.length * 0.95)],
        },
      };
    }

    async function count(samples: Awaited<ReturnType<typeof observe>>['samples']) {
      const engine = new Engine({
        source: replay(samples), createDetector: passthrough<number | null>, createProcessor: createCurlProcessor,
      });
      const events: number[] = [];
      engine.on('rep.completed', event => events.push(event.timestamp));
      await engine.start();
      return events;
    }

    try {
      const original = await observe(61_500);
      const occluded = await observe(55_500, true);
      return {
        full: await count(original.samples),
        partial: await count(original.samples.filter(frame => frame.timestamp <= 50_300)),
        held: await count(original.samples.filter(frame => frame.timestamp <= 52_200)),
        occluded: await count(occluded.samples),
        sawLoss: occluded.samples.some(frame => frame.timestamp >= 51_400 && frame.timestamp <= 52_800 && frame.value === null),
        measurements: original.measurements,
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }, { modelPath: '/pose.ts', corePath: '/@fs' + process.cwd() + '/src/index.ts' });

  expect(external).toEqual([]);
  expect(result.full).toHaveLength(2);
  for (const [index, [start, end]] of [[53_200, 54_000], [59_300, 60_000]].entries()) {
    expect(result.full[index]).toBeGreaterThanOrEqual(start!);
    expect(result.full[index]).toBeLessThanOrEqual(end!);
  }
  expect(result.partial).toEqual([]);
  expect(result.held).toEqual([]);
  expect(result.sawLoss).toBe(true);
  expect(result.occluded).toEqual([]);
  console.log('MediaPipe CPU inference', result.measurements, 'rep completion times', result.full);
});

test('counts curls in the playground from a browser media stream', async ({ page }) => {
  await page.route('**/cdc-curls.webm', route => route.fulfill({
    path: '.cache/validation/cdc-curls.webm', contentType: 'video/webm',
  }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        const clip = document.createElement('video');
        clip.muted = true;
        clip.playbackRate = 2;
        clip.src = URL.createObjectURL(await (await fetch('/cdc-curls.webm')).blob());
        await new Promise<void>(resolve => { clip.onloadeddata = () => resolve(); });
        await new Promise<void>(resolve => {
          clip.onseeked = () => resolve();
          clip.currentTime = 47;
        });

        const canvas = document.createElement('canvas');
        canvas.width = 130;
        canvas.height = 240;
        const context = canvas.getContext('2d')!;
        const stream = canvas.captureStream(25);
        const track = stream.getVideoTracks()[0]!;
        const paint = setInterval(() => {
          if (track.readyState === 'ended') {
            clearInterval(paint);
            clip.pause();
            URL.revokeObjectURL(clip.src);
            return;
          }
          context.drawImage(clip, 145, 0, 130, 240, 0, 0, 130, 240);
        }, 40);
        await clip.play();
        return stream;
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Bicep curls' }).click();
  await page.getByRole('button', { name: 'Start camera' }).click();
  await expect(page.getByRole('status')).toHaveText('Live', { timeout: 15_000 });
  await expect(page.locator('.events code')).toHaveText(['rep.completed', 'rep.completed'], { timeout: 15_000 });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Idle');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Replay recording' }).click();
  await expect(page.locator('.events code')).toHaveText(['rep.completed', 'rep.completed']);
});
