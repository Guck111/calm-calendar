// The built-in reminder sounds, synthesized here so that no one else's recording is shipped with the app.
// Run: node scripts/make-sounds.mjs — writes src-tauri/sounds/*.wav (mono, 16 bit, 44.1 kHz), the same bytes every time.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RATE = 44_100;
const PEAK = 0.7;
const ATTACK = 0.004;
const FADE_OUT = 0.03;

/** One struck note: partials that each ring out at their own speed.
 *  partials: [frequency ratio, loudness, seconds for the partial to fade to about a third] */
const strike = (samples, at, frequency, partials) => {
  const first = Math.round(at * RATE);
  for (let i = first; i < samples.length; i++) {
    const t = (i - first) / RATE;
    const attack = Math.min(1, t / ATTACK);
    let value = 0;
    for (const [ratio, loudness, decay] of partials) {
      value += loudness * Math.exp(-t / decay) * Math.sin(2 * Math.PI * frequency * ratio * t);
    }
    samples[i] += attack * value;
  }
};

const render = (seconds, notes) => {
  const samples = new Float64Array(Math.round(seconds * RATE));
  for (const [at, frequency, partials] of notes) strike(samples, at, frequency, partials);
  const fade = Math.round(FADE_OUT * RATE);
  for (let i = 0; i < fade; i++) samples[samples.length - 1 - i] *= i / fade;
  const loudest = samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
  return samples.map((v) => (v / loudest) * PEAK);
};

const wav = (samples) => {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(v * 32767), i * 2));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
};

const SOFT = [[1, 1, 0.42], [2, 0.3, 0.22], [3, 0.1, 0.12], [4.2, 0.04, 0.07]];
const BELL = [[0.5, 0.22, 1.1], [1, 1, 0.8], [2.76, 0.4, 0.42], [5.4, 0.2, 0.24], [8.93, 0.08, 0.12]];
const WOOD = [[1, 1, 0.16], [4, 0.22, 0.06], [10, 0.05, 0.025]];

const SOUNDS = {
  // two soft notes, a third apart: E5 then C5
  chime: render(1.6, [[0, 659.26, SOFT], [0.34, 523.25, SOFT]]),
  // one bell with the uneven overtones of metal: G5
  bell: render(2.4, [[0, 783.99, BELL]]),
  // three quick wooden notes going up: C5, E5, G5
  marimba: render(1.0, [[0, 523.25, WOOD], [0.13, 659.26, WOOD], [0.26, 783.99, WOOD]]),
};

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri", "sounds");
mkdirSync(dir, { recursive: true });
for (const [name, samples] of Object.entries(SOUNDS)) {
  const file = join(dir, `${name}.wav`);
  writeFileSync(file, wav(samples));
  console.log(file, `${(samples.length / RATE).toFixed(2)} s`);
}
