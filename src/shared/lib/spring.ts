// The spring that brings a dropped event from where it was let go into its slot
export type Spring = { x: number; y: number; vx: number; vy: number };

const STIFFNESS = 320;
const DAMPING = 18;
/** seconds: a long pause between frames must not throw the event far past its slot */
const MAX_STEP = 0.032;
const REST_OFFSET = 0.3;
const REST_SPEED = 6;

export const springFrom = (x: number, y: number): Spring => ({ x, y, vx: 0, vy: 0 });

const pull = (offset: number, speed: number, dt: number) => {
  const v = speed + (-STIFFNESS * offset - DAMPING * speed) * dt;
  return [offset + v * dt, v] as const;
};

/** one frame of `seconds`; null once the event rests in its slot */
export const stepSpring = (s: Spring, seconds: number): Spring | null => {
  const dt = Math.min(MAX_STEP, Math.max(0, seconds));
  const [x, vx] = pull(s.x, s.vx, dt);
  const [y, vy] = pull(s.y, s.vy, dt);
  const rest = Math.max(Math.abs(x), Math.abs(y)) < REST_OFFSET && Math.max(Math.abs(vx), Math.abs(vy)) < REST_SPEED;
  return rest ? null : { x, y, vx, vy };
};
