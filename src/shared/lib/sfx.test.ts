// Quiet UI sounds synthesized with Web Audio: what each one schedules, and silence on every failure
import { describe, expect, it, vi } from "vitest";
import { createSfx, type AudioLike } from "./sfx";

type Call = [string, ...number[]];

const param = (log: Call[], name: string) => ({
  value: 0,
  setValueAtTime: (v: number, at: number) => void log.push([`${name}.set`, v, at]),
  exponentialRampToValueAtTime: (v: number, at: number) => void log.push([`${name}.ramp`, v, at]),
});

type Node = { kind: string; log: Call[]; links: Node[]; [k: string]: unknown };

/** a fake AudioContext that records the nodes it made and what was scheduled on them */
const fakeContext = ({ state = "running", currentTime = 1 } = {}) => {
  const nodes: Node[] = [];
  const destination = { kind: "destination", log: [], links: [] } as Node;
  const node = (kind: string, extra: (log: Call[]) => object = () => ({})): Node => {
    const log: Call[] = [];
    const n: Node = {
      kind,
      log,
      links: [],
      connect: (to: Node) => void n.links.push(to),
      start: (at: number) => void log.push(["start", at]),
      stop: (at: number) => void log.push(["stop", at]),
      ...extra(log),
    };
    nodes.push(n);
    return n;
  };
  const ac = {
    state,
    currentTime,
    sampleRate: 1000,
    destination,
    resume: vi.fn(async () => {}),
    createBuffer: (_channels: number, length: number, rate: number) => {
      const data = new Float32Array(length);
      return { length, rate, getChannelData: () => data, data };
    },
    createBufferSource: () => node("noise", () => ({ buffer: null })),
    createBiquadFilter: () => node("filter", (log) => ({ type: "", frequency: param(log, "freq"), Q: param(log, "q") })),
    createGain: () => node("gain", (log) => ({ gain: param(log, "gain") })),
    createOscillator: () => node("tone", (log) => ({ type: "", frequency: param(log, "freq") })),
  };
  return { ac, nodes, destination };
};

const asAudio = (ac: object) => ac as unknown as AudioLike;

/** each voice from its source to the speakers: tone → gain, noise → filter → gain */
const voices = (nodes: Node[]) =>
  nodes
    .filter((n) => n.kind === "tone" || n.kind === "noise")
    .map((src) => {
      const chain = [src];
      while (chain[chain.length - 1].links[0]) chain.push(chain[chain.length - 1].links[0]);
      return chain;
    });

const play = (sound: Parameters<ReturnType<typeof createSfx>>[0], opts?: { state?: string; currentTime?: number }) => {
  const fake = fakeContext(opts);
  createSfx(() => asAudio(fake.ac))(sound);
  return { ...fake, voices: voices(fake.nodes) };
};

const close = (got: Call[], want: Call[]) => {
  expect(got.map((c) => c[0])).toEqual(want.map((c) => c[0]));
  got.forEach((c, i) => c.slice(1).forEach((v, j) => expect(v).toBeCloseTo(want[i][j + 1] as number, 9)));
};

describe("the sounds", () => {
  it("pick: band-pass noise 2400 Hz, Q 1.4, gain 0.08 fading to silence in 30 ms, 5 ms from now", () => {
    const { voices: [[noise, filter, gain, out]], destination } = play("pick", { currentTime: 2 });
    expect(out).toBe(destination);
    expect(filter.type).toBe("bandpass");
    expect((filter.frequency as { value: number }).value).toBe(2400);
    expect((filter.Q as { value: number }).value).toBe(1.4);
    close(gain.log, [
      ["gain.set", 0.08, 2.005],
      ["gain.ramp", 0.0001, 2.035],
    ]);
    close(noise.log, [
      ["start", 2.005],
      ["stop", 2.055],
    ]);
  });

  it("noise is white noise as long as the burst, fading linearly", () => {
    const { voices: [[noise]] } = play("pick");
    const { data } = noise.buffer as { data: Float32Array };
    // 30 ms at 1000 samples a second
    expect(data.length).toBe(30);
    data.forEach((v, i) => expect(Math.abs(v)).toBeLessThanOrEqual(1 - i / 30));
    expect(new Set(data).size).toBeGreaterThan(20);
    expect(data.some((v) => v > 0.1) && data.some((v) => v < -0.1)).toBe(true);
  });

  it("tick: a sine gliding 2600 → 2400 Hz, gain 0.02, 12 ms", () => {
    const { voices: [[tone, gain]] } = play("tick");
    expect(tone.type).toBe("sine");
    close(tone.log, [
      ["freq.set", 2600, 1.005],
      ["freq.ramp", 2400, 1.017],
      ["start", 1.005],
      ["stop", 1.037],
    ]);
    close(gain.log, [
      ["gain.set", 0.02, 1.005],
      ["gain.ramp", 0.0001, 1.017],
    ]);
  });

  it("drop: a water drop, a sine rising 600 → 1300 Hz, and its quieter, higher echo 75 ms later", () => {
    const { voices: heard } = play("drop");
    expect(heard).toHaveLength(2);
    const [[drop, dropGain], [echo, echoGain]] = heard;
    expect([drop.type, echo.type]).toEqual(["sine", "sine"]);
    close(drop.log, [
      ["freq.set", 600, 1.005],
      ["freq.ramp", 1300, 1.065],
      ["start", 1.005],
      ["stop", 1.085],
    ]);
    close(dropGain.log, [
      ["gain.set", 0.09, 1.005],
      ["gain.ramp", 0.0001, 1.065],
    ]);
    close(echo.log, [
      ["freq.set", 900, 1.08],
      ["freq.ramp", 1700, 1.13],
      ["start", 1.08],
      ["stop", 1.15],
    ]);
    close(echoGain.log, [
      ["gain.set", 0.035, 1.08],
      ["gain.ramp", 0.0001, 1.13],
    ]);
  });

  it("switch: two band-pass clicks, 3600 Hz then 2200 Hz 32 ms later", () => {
    const { voices: [[first, f1, g1], [second, f2, g2]] } = play("switch");
    expect([f1.type, (f1.frequency as { value: number }).value, (f1.Q as { value: number }).value]).toEqual(["bandpass", 3600, 2]);
    expect([f2.type, (f2.frequency as { value: number }).value, (f2.Q as { value: number }).value]).toEqual(["bandpass", 2200, 2]);
    close(g1.log, [
      ["gain.set", 0.12, 1.005],
      ["gain.ramp", 0.0001, 1.021],
    ]);
    close(g2.log, [
      ["gain.set", 0.07, 1.037],
      ["gain.ramp", 0.0001, 1.057],
    ]);
    close(first.log, [
      ["start", 1.005],
      ["stop", 1.041],
    ]);
    close(second.log, [
      ["start", 1.037],
      ["stop", 1.077],
    ]);
  });
});

describe("the audio context", () => {
  it("is made on the first sound and reused after", () => {
    const fake = fakeContext();
    const make = vi.fn(() => asAudio(fake.ac));
    const sfx = createSfx(make);
    expect(make).not.toHaveBeenCalled();
    sfx("tick");
    sfx("tick");
    expect(make).toHaveBeenCalledTimes(1);
    expect(voices(fake.nodes)).toHaveLength(2);
  });

  it("is resumed when the browser suspended it", () => {
    const { ac } = play("tick", { state: "suspended" });
    expect(ac.resume).toHaveBeenCalled();
    const running = play("tick");
    expect(running.ac.resume).not.toHaveBeenCalled();
  });

  it("a refused resume is no unhandled rejection", async () => {
    // the project has no Node types: only this much of process is needed
    const { process } = globalThis as unknown as {
      process: { on: (e: string, f: (reason: unknown) => void) => void; off: (e: string, f: (reason: unknown) => void) => void };
    };
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const fake = fakeContext({ state: "suspended" });
    let asked = 0;
    // a plain function: a vi.fn would itself handle the promise it returns, to record how it settled
    const refusing = async () => {
      asked++;
      throw new Error("not allowed to start");
    };
    createSfx(() => asAudio({ ...fake.ac, resume: refusing }))("pick");
    await new Promise((r) => setTimeout(r, 10));
    process.off("unhandledRejection", unhandled);
    expect(asked).toBe(1);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe("no sound and no error", () => {
  it("without Web Audio", () => {
    const make = vi.fn(() => null);
    const sfx = createSfx(make);
    expect(() => sfx("drop")).not.toThrow();
    sfx("drop");
    expect(make).toHaveBeenCalledTimes(2);
  });

  it("when the context cannot be made", () => {
    expect(() =>
      createSfx(() => {
        throw new Error("too many contexts");
      })("pick"),
    ).not.toThrow();
  });

  it("when a node cannot be made", () => {
    const fake = fakeContext();
    const broken = {
      ...fake.ac,
      createOscillator: () => {
        throw new Error("closed");
      },
    };
    expect(() => createSfx(() => asAudio(broken))("tick")).not.toThrow();
  });

  it("the default context is the window's, made once", () => {
    const fake = fakeContext();
    const made = vi.fn(function () {
      return fake.ac;
    });
    vi.stubGlobal("AudioContext", made);
    const sfx = createSfx();
    sfx("pick");
    sfx("tick");
    vi.unstubAllGlobals();
    expect(made).toHaveBeenCalledTimes(1);
    expect(voices(fake.nodes)).toHaveLength(2);
  });

  it("a window without Web Audio is silent", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(() => createSfx()("pick")).not.toThrow();
    vi.unstubAllGlobals();
  });
});
