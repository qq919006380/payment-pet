export const PANCAKE_THEME = {
  id: 'pancake', displayName: 'Pancake', width: 192, height: 208, columns: 8, rows: 9,
  animations: {
    idle: { row: 0, frames: 6, durationsMs: [280, 110, 110, 140, 140, 320] },
    'running-right': { row: 1, frames: 8, durationsMs: [120, 120, 120, 120, 120, 120, 120, 220] },
    'running-left': { row: 2, frames: 8, durationsMs: [120, 120, 120, 120, 120, 120, 120, 220] },
    waving: { row: 3, frames: 4, durationsMs: [140, 140, 140, 280] },
    jumping: { row: 4, frames: 5, durationsMs: [140, 140, 140, 140, 280] },
    failed: { row: 5, frames: 8, durationsMs: [140, 140, 140, 140, 140, 140, 140, 240] },
    waiting: { row: 6, frames: 6, durationsMs: [150, 150, 150, 150, 150, 260] },
    running: { row: 7, frames: 6, durationsMs: [120, 120, 120, 120, 120, 220] },
    review: { row: 8, frames: 6, durationsMs: [150, 150, 150, 150, 150, 280] },
  },
} as const;
export type PetAnimation = keyof typeof PANCAKE_THEME.animations;

export function animationFrame(animation: PetAnimation, elapsedMs: number): number {
  const durations = PANCAKE_THEME.animations[animation].durationsMs;
  let remaining = Math.max(0, elapsedMs) % durations.reduce<number>((sum, value) => sum + value, 0);
  for (let index = 0; index < durations.length; index++) {
    if (remaining < durations[index]!) return index;
    remaining -= durations[index]!;
  }
  return 0;
}
