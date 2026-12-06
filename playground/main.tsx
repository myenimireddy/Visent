import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  camera, createCurlProcessor, createMotionScoreProcessor, createVideoMotionDetector, Engine,
  passthrough, record, replay,
} from '../src/index.js';
import type { Arm, CurlEvent, CurlPhase, Detector, MotionEvent, Sample, Source, VisentEvent } from '../src/index.js';
import { createPoseDetector } from './pose.js';
import { curlRanges, exampleTrace, parseTrace, sampleLimit } from './trace.js';
import type { CurlRange, Mode, Trace } from './trace.js';
import './style.css';

type PlaygroundEvent = VisentEvent<MotionEvent | CurlEvent> & { wallTime?: Date };
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

function App() {
  const [mode, setMode] = useState<Mode>('motion');
  const [arm, setArm] = useState<Arm>('right');
  const [curlRange, setCurlRange] = useState<CurlRange>('full');
  const [phase, setPhase] = useState<CurlPhase>();
  const [status, setStatus] = useState('Idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [latest, setLatest] = useState<number | null>();
  const [moving, setMoving] = useState(false);
  const [count, setCount] = useState(0);
  const [events, setEvents] = useState<PlaygroundEvent[]>([]);
  const [recorded, setRecorded] = useState(0);
  const [trace, setTrace] = useState<Trace>();
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => session.current?.abort(), []);

  function append(event: PlaygroundEvent) {
    setEvents(previous => [event, ...previous].slice(0, 25));
  }

  async function run<Input>(
    source: Source<Input>,
    createDetector: () => Detector<Input, number | null>,
    settings: Trace,
    signal: AbortSignal,
    onObservation: (sample: Sample<number | null>) => void,
  ) {
    const motion = createMotionScoreProcessor();
    const process = settings.mode === 'motion'
      ? (sample: Sample<number | null>) => sample.value === null ? [] : motion({ ...sample, value: sample.value })
      : createCurlProcessor({ arm: settings.arm, ...curlRanges[settings.curlRange ?? 'full'],
        trackingGraceMs: settings.trackingGraceMs, confirmationMs: settings.confirmationMs, onPhase: setPhase });
    const engine = new Engine<Input, number | null, MotionEvent | CurlEvent>({
      source, createDetector, createProcessor: () => record<number | null, MotionEvent | CurlEvent>(process, onObservation),
    });
    function appendWithTime(event: VisentEvent<MotionEvent | CurlEvent>) {
      const first = settings.samples[0];
      const wallTime = settings.capturedAt && first
        ? new Date(Date.parse(settings.capturedAt) + (event.timestamp - first.timestamp))
        : undefined;
      append({ ...event, wallTime: wallTime && Number.isFinite(wallTime.getTime()) ? wallTime : undefined });
    }
    engine.on('motion.started', event => { setMoving(true); appendWithTime(event); });
    engine.on('motion.ended', event => { setMoving(false); appendWithTime(event); });
    engine.on('rep.completed', event => { setCount(event.count); appendWithTime(event); });

    const stop = () => { void engine.stop(); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      if (!signal.aborted) await engine.start();
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  async function withSession(work: (signal: AbortSignal) => Promise<void>) {
    if (session.current) return;
    const controller = new AbortController();
    session.current = controller;
    setBusy(true);
    setError('');
    clearResults();
    try {
      await work(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      session.current = undefined;
      setBusy(false);
      setStatus('Idle');
    }
  }

  function clearResults() {
    setLatest(undefined);
    setMoving(false);
    setPhase(undefined);
    setCount(0);
    setEvents([]);
  }

  function startCamera() {
    const element = video.current;
    if (!element) return;
    void withSession(async signal => {
      const capture: Trace = { version: 1, mode, arm, curlRange: mode === 'curl' ? curlRange : undefined,
        trackingGraceMs: mode === 'curl' ? 250 : undefined,
        confirmationMs: mode === 'curl' ? 100 : undefined, samples: [] };
      setTrace(undefined);
      setRecorded(0);
      setStatus(mode === 'curl' ? 'Loading pose model' : 'Waiting for camera');
      const pose = mode === 'curl' ? await createPoseDetector(arm) : undefined;
      try {
        if (signal.aborted) return;
        setStatus('Waiting for camera');
        const detector = pose ? { detect: pose.detect } : createVideoMotionDetector();
        await run(camera({ video: element }), () => detector, capture, signal, sample => {
          setStatus('Live');
          setLatest(sample.value);
          capture.capturedAt ??= new Date().toISOString();
          if (capture.samples.length < sampleLimit) {
            capture.samples.push(sample);
            setRecorded(capture.samples.length);
          }
        });
      } finally {
        await pose?.dispose();
        if (capture.samples.length) setTrace(capture);
      }
    });
  }

  function playTrace(recording: Trace) {
    setMode(recording.mode);
    setArm(recording.arm);
    setCurlRange(recording.curlRange ?? 'full');
    void withSession(async signal => {
      setStatus('Replaying');
      await run(replay(recording.samples), passthrough<number | null>, recording,
        signal, sample => setLatest(sample.value));
    });
  }

  function download() {
    if (!trace) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(trace)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `visent-${trace.mode}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const { extended, flexed } = curlRanges[curlRange];
  const curlPrompt = {
    extend: `Extend your arm to ${extended}° or more`,
    curl: `Curl to ${flexed}° or less`,
    lower: `Lower to ${extended}° or more to count the rep`,
    'tracking-lost': 'Turn sideways with your selected arm closest to the camera. Keep its shoulder, elbow, and wrist in view.',
  };

  const preview = status === 'Live' || status === 'Waiting for camera';
  return (
    <main>
      <header className="masthead">
        <div className="brand"><span className="brand-mark" aria-hidden="true">◈</span> Visent</div>
        <span className="local"><i /> Local processing</span>
      </header>
      <div className="title">
        <h1>Camera playground</h1>
        <p>Detect motion, count curls, or replay an observation recording.</p>
      </div>

      <div className="layout">
        <section className="panel capture" aria-label="Capture">
          <div className="toolbar">
            <div className="modes" aria-label="Detection mode">
              <button disabled={busy} aria-pressed={mode === 'motion'} onClick={() => { setMode('motion'); clearResults(); }}>Motion</button>
              <button disabled={busy} aria-pressed={mode === 'curl'} onClick={() => { setMode('curl'); clearResults(); }}>Bicep curls</button>
            </div>
            <span className="status" role="status"><i className={status === 'Live' ? 'active' : ''} />{status}</span>
          </div>
          <div className="preview">
            <video ref={video} autoPlay muted playsInline className={preview ? 'visible' : ''} aria-label="Camera preview" />
            {!preview && <div className="placeholder"><span aria-hidden="true">◎</span><p>Camera preview</p></div>}
          </div>
          <div className="controls">
            <button className="primary" disabled={busy} onClick={startCamera}>Start camera</button>
            <button disabled={!busy} onClick={() => session.current?.abort()}>Stop</button>
            {mode === 'curl' && <label>Arm <select value={arm} disabled={busy} onChange={event => { setArm(event.target.value as Arm); clearResults(); }}>
              <option value="right">Right</option><option value="left">Left</option>
            </select></label>}
            {mode === 'curl' && <label>Range <select value={curlRange} disabled={busy} onChange={event => {
              setCurlRange(event.target.value as CurlRange);
              clearResults();
            }}>
              <option value="full">Full</option><option value="shorter">Shorter</option>
            </select></label>}
          </div>
          {mode === 'curl' && <p className="hint">Full range uses 145° extension and 80° flexion. Shorter range uses 135° and 95°.</p>}
          {error && <p className="error" role="alert">{error}</p>}
        </section>

        <div className="sidebar">
          <section className="panel metrics" aria-label="Current observation">
            <span>{mode === 'motion' ? 'Motion score' : 'Repetitions'}</span>
            <strong>{mode === 'motion' ? latest == null ? '—' : `${(latest * 100).toFixed(1)}%` : count}</strong>
            <small>{mode === 'motion' ? moving ? 'Motion detected' : 'Still'
              : latest === undefined ? 'Elbow angle —' : latest === null ? 'Tracking lost' : `Elbow angle ${Math.round(latest)}°`}</small>
            {mode === 'curl' && phase && <small aria-live="polite">{curlPrompt[phase]}</small>}
          </section>
          <section className="panel event-panel">
            <h2>Events</h2>
            {events.length === 0 ? <p className="empty">Waiting for events.</p> : <ol className="events">
              {events.map((event, index) => <li key={index}><code>{event.type}</code><span>{Math.round(event.timestamp)} ms</span>
                {event.wallTime && <time dateTime={event.wallTime.toISOString()}>{dateFormat.format(event.wallTime)}</time>}</li>)}
            </ol>}
          </section>
        </div>

        <section className="panel recordings">
          <div><h2>Observation recording</h2><p>{recorded ? `${recorded.toLocaleString()} samples${recorded === sampleLimit ? ' · limit reached' : ''}` : 'Camera sessions record scores or elbow angles.'}</p></div>
          <div className="record-actions">
            <button disabled={busy} onClick={() => playTrace({ ...exampleTrace(mode, arm), curlRange })}>Replay example</button>
            <button disabled={busy || !trace} onClick={() => { if (trace) playTrace(trace); }}>Replay recording</button>
            <button disabled={busy || !trace} onClick={download}>Export JSON</button>
            <label className={busy ? 'file disabled' : 'file'}>Import JSON<input type="file" accept=".json,application/json" aria-label="Import JSON" disabled={busy}
              onChange={async event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (!file) return;
                try {
                  if (file.size > 2_000_000) throw new Error('Recording exceeds 2 MB');
                  const imported = parseTrace(await file.text());
                  if (session.current) return;
                  setTrace(imported);
                  setRecorded(imported.samples.length);
                  playTrace(imported);
                } catch (cause) {
                  setError(cause instanceof Error ? cause.message : String(cause));
                }
              }} /></label>
          </div>
        </section>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
