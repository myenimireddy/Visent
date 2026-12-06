import { expect, test } from '@playwright/test';

test('replays motion and curls, imports JSON, and rejects invalid recordings', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Replay example' }).click();
  await expect(page.locator('.events code')).toHaveText(['motion.ended', 'motion.started']);
  await expect(page.locator('.events li span')).toHaveText(['540 ms', '180 ms']);
  await expect(page.locator('.events time')).toHaveCount(0);

  await page.getByRole('button', { name: 'Bicep curls' }).click();
  await page.getByRole('button', { name: 'Replay example' }).click();
  await expect(page.getByRole('region', { name: 'Current observation' })).toContainText('2');
  await expect(page.locator('.events code')).toHaveText(['rep.completed', 'rep.completed']);

  const input = page.getByLabel('Import JSON');
  await input.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.getByRole('alert')).toHaveText('Invalid Visent recording');
  await input.setInputFiles({
    name: 'motion.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 1, mode: 'motion', arm: 'right', capturedAt: '2026-12-06T15:20:00.000Z',
      samples: [{ timestamp: 13, value: 0.5 }, { timestamp: 22, value: 0 }],
    })),
  });
  await expect(page.locator('.events li span')).toHaveText(['22 ms', '13 ms']);
  await expect(page.locator('.events time').nth(0)).toHaveAttribute('datetime', '2026-12-06T15:20:00.009Z');
  await expect(page.locator('.events time').nth(1)).toHaveAttribute('datetime', '2026-12-06T15:20:00.000Z');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON' }).click();
  expect((await download).suggestedFilename()).toBe('visent-motion.json');
});

test('processes a browser media stream, stops its track and replays the same observations', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 120;
        const context = canvas.getContext('2d')!;
        context.fillStyle = 'black';
        context.fillRect(0, 0, 160, 120);
        const stream = canvas.captureStream(25);
        const videoTrack = stream.getVideoTracks()[0]!;
        let color = 'black';
        const change = setInterval(() => {
          context.fillStyle = color;
          context.fillRect(0, 0, 160, 120);
        }, 40);
        Object.assign(window, {
          paintCamera: () => { color = 'white'; },
          cameraTrackState: () => {
            if (videoTrack.readyState === 'ended') clearInterval(change);
            return videoTrack.readyState;
          },
        });
        return stream;
      },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Start camera' }).click();
  await expect(page.getByRole('status')).toHaveText('Live');
  await page.evaluate(() => Reflect.get(window, 'paintCamera')());
  await expect(page.locator('.events code')).toHaveText(['motion.ended', 'motion.started']);

  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Idle');
  expect(await page.evaluate(() => Reflect.get(window, 'cameraTrackState')())).toBe('ended');
  expect(await page.locator('video').evaluate(video => (video as HTMLVideoElement).srcObject)).toBeNull();
  const timestamps = await page.locator('.events li span').allTextContents();
  const dates = await page.locator('.events time').allTextContents();
  expect(dates).toHaveLength(2);
  await page.getByRole('button', { name: 'Replay recording' }).click();
  await expect(page.locator('.events li span')).toHaveText(timestamps);
  await expect(page.locator('.events time')).toHaveText(dates);
});

test('shows denied camera permissions and leaves controls usable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: () => Promise.reject(new DOMException('Camera access denied', 'NotAllowedError')),
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Start camera' }).click();
  await expect(page.getByRole('alert')).toHaveText('Camera access denied');
  await expect(page.getByRole('button', { name: 'Start camera' })).toBeEnabled();
});

test('explains why a narrower curl is waiting and preserves the selected range on replay', async ({ page }) => {
  await page.goto('/');
  const input = page.getByLabel('Import JSON');
  const samples = [140, 105, 90, 105, 140].map((value, index) => ({ value, timestamp: index * 100 }));
  const recording = { version: 1, mode: 'curl', arm: 'right', samples };

  await input.setInputFiles({
    name: 'full.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(recording)),
  });
  await expect(page.getByText('Extend your arm to 145° or more')).toBeVisible();
  await expect(page.locator('.events code')).toHaveCount(0);

  await input.setInputFiles({
    name: 'shorter.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...recording, curlRange: 'shorter' })),
  });
  await expect(page.getByLabel('Range')).toHaveValue('shorter');
  await expect(page.locator('.events code')).toHaveText(['rep.completed']);
  await page.getByLabel('Range').selectOption('full');
  await page.getByRole('button', { name: 'Replay recording' }).click();
  await expect(page.getByLabel('Range')).toHaveValue('shorter');
  await expect(page.locator('.events li span')).toHaveText(['400 ms']);
});

test('replays a short curl tracking dropout without changing legacy traces', async ({ page }) => {
  await page.goto('/');
  const input = page.getByLabel('Import JSON');
  const samples = [155, 75, null, null, 155].map((value, index) => ({ timestamp: index * 100, value }));
  const recording = { version: 1, mode: 'curl', arm: 'right', samples };
  await input.setInputFiles({
    name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(recording)),
  });
  await expect(page.getByText('Curl to 80° or less')).toBeVisible();
  await expect(page.locator('.events code')).toHaveCount(0);
  await input.setInputFiles({
    name: 'current.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...recording, trackingGraceMs: 250 })),
  });
  await expect(page.locator('.events code')).toHaveText(['rep.completed']);
});

test('counts a curl only after a stable return despite angle spikes', async ({ page }) => {
  await page.goto('/');
  const samples = [
    [0, 160], [100, 160], [200, 75], [300, 75],
    [350, 153], [390, 75], [440, 155], [540, 155],
    [580, 75], [620, 155], [720, 155],
  ].map(([timestamp, value]) => ({ timestamp, value }));
  await page.getByLabel('Import JSON').setInputFiles({
    name: 'angle-spikes.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 1, mode: 'curl', arm: 'right', confirmationMs: 100, samples,
    })),
  });
  await expect(page.getByRole('region', { name: 'Current observation' }).locator('strong')).toHaveText('1');
  await expect(page.locator('.events code')).toHaveText(['rep.completed']);
  await expect(page.locator('.events li span')).toHaveText(['540 ms']);
});
