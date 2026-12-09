// Quiet UI sounds synthesized with Web Audio, no files. Noise bursts are white noise with a linear fade
// through a biquad filter; tones are sine glides; every gain falls exponentially to near silence.

export type Sound = "pick" | "tick" | "drop" | "switch";

type Noise = { at: number; filter: BiquadFilterType; freq: number; q: number; gain: number; dur: number };
type Tone = { at: number; from: number; to: number; gain: number; dur: number };
type Voice = Noise | Tone;

const SOUNDS: Record<Sound, Voice[]> = {
  pick: [{ at: 0, filter: "bandpass", freq: 2400, q: 1.4, gain: 0.08, dur: 0.03 }],
  tick: [{ at: 0, from: 2600, to: 2400, gain: 0.02, dur: 0.012 }],
  drop: [
    { at: 0, from: 150, to: 58, gain: 0.28, dur: 0.17 },
    { at: 0, filter: "lowpass", freq: 520, q: 0.7, gain: 0.07, dur: 0.07 },
  ],
  switch: [
    { at: 0, filter: "bandpass", freq: 3600, q: 2, gain: 0.12, dur: 0.016 },
    { at: 0.032, filter: "bandpass", freq: 2200, q: 2, gain: 0.07, dur: 0.02 },
  ],
};

/** a sound starts a moment later, so its first values are scheduled in time */
const LEAD = 0.005;
const SILENCE = 0.0001;
/** a source stops a little after its gain reached silence */
const TAIL = 0.02;

export type AudioLike = Pick<
  AudioContext,
  | "state"
  | "currentTime"
  | "sampleRate"
  | "destination"
  | "resume"
  | "createBuffer"
  | "createBufferSource"
  | "createBiquadFilter"
  | "createGain"
  | "createOscillator"
>;

const fading = (ac: AudioLike, at: number, gain: number, dur: number) => {
  const g = ac.createGain();
  g.gain.setValueAtTime(gain, at);
  g.gain.exponentialRampToValueAtTime(SILENCE, at + dur);
  g.connect(ac.destination);
  return g;
};

const noise = (ac: AudioLike, at: number, v: Noise) => {
  const length = Math.floor(ac.sampleRate * v.dur);
  const buffer = ac.createBuffer(1, length, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (const i of data.keys()) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const filter = ac.createBiquadFilter();
  filter.type = v.filter;
  filter.frequency.value = v.freq;
  filter.Q.value = v.q;
  src.connect(filter);
  filter.connect(fading(ac, at, v.gain, v.dur));
  return src;
};

const tone = (ac: AudioLike, at: number, v: Tone) => {
  const osc = ac.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(v.from, at);
  osc.frequency.exponentialRampToValueAtTime(v.to, at + v.dur);
  osc.connect(fading(ac, at, v.gain, v.dur));
  return osc;
};

const schedule = (ac: AudioLike, sound: Sound) => {
  const now = ac.currentTime + LEAD;
  for (const v of SOUNDS[sound]) {
    const at = now + v.at;
    const src = "filter" in v ? noise(ac, at, v) : tone(ac, at, v);
    src.start(at);
    src.stop(at + v.dur + TAIL);
  }
};

/** a window without Web Audio throws here, and the sound stays silent */
const windowContext = (): AudioLike => new AudioContext();

/** plays a sound; the context is made on the first one (always from a user's gesture) and woken if suspended.
 *  No Web Audio, a refused context or a broken node: silence, never an error */
export const createSfx = (make: () => AudioLike | null = windowContext) => {
  let ac: AudioLike | null = null;
  return (sound: Sound): void => {
    try {
      ac ??= make();
      // Stryker disable next-line ConditionalExpression: without a context the next line throws, and the catch keeps it silent
      if (!ac) return;
      if (ac.state === "suspended") ac.resume().catch(() => {});
      schedule(ac, sound);
    } catch {
      // a sound is a nicety: nothing to report
    }
  };
};
