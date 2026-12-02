import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mountHeroPet } from '../site/src/scripts/hero-pet.ts';

test('the home pet launches from its position in the viewport and enables sound on click', async () => {
  const originalMatchMedia = globalThis.matchMedia;
  const reducedMotion = { matches: false };
  globalThis.matchMedia = () => reducedMotion;

  try {
    const spriteAnimations = [];
    const amountAnimations = [];
    const animationTarget = (timeline) => ({
      animate(frames, timing) {
        const record = { frames, timing, cancelled: false, cancel() { this.cancelled = true; } };
        timeline.push(record);
        return record;
      },
    });
    const sprite = animationTarget(spriteAnimations);
    const amount = animationTarget(amountAnimations);
    const pet = Object.assign(new EventTarget(), {
      querySelector: (selector) => selector === '.hero-pet-sprite' ? sprite : amount,
      getBoundingClientRect: () => ({ left: 40, top: 600, width: 190, height: 200 }),
    });
    const css = new Map();
    const classes = new Set();
    const layer = {
      childElementCount: 38,
      classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
      style: { setProperty: (key, value) => css.set(key, value) },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 900 }),
      getAnimations: () => (reducedMotion.matches ? [800] : [2400, 2800]).map((endTime) => ({
        effect: { getComputedTiming: () => ({ endTime }) },
      })),
      offsetWidth: 390,
    };
    const playedAt = [];
    const sound = { currentTime: 3.7, play: async () => { playedAt.push(sound.currentTime); } };
    const enter = (pointerType) => pet.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType }));
    mountHeroPet(pet, layer, sound);

    enter('touch');
    assert.equal(spriteAnimations.length, 0);
    assert.equal(amountAnimations.length, 0);

    enter('mouse');
    assert.equal(spriteAnimations[0].timing, 840);
    assert.deepEqual(spriteAnimations[1].timing, { delay: 2800, duration: 700 });
    assert.equal(amountAnimations[0].timing.delay, 2800);
    assert.deepEqual(playedAt, []);
    assert.equal(css.get('--pet-x'), '-60px');
    assert.equal(css.get('--pet-y'), '256px');
    assert.ok(classes.has('is-celebrating'));

    pet.dispatchEvent(new Event('click'));
    assert.ok(spriteAnimations[1].cancelled);
    assert.ok(amountAnimations[0].cancelled);
    await Promise.resolve();
    sound.currentTime = 3.7;
    enter('mouse');
    assert.deepEqual(playedAt, [0, 0]);
    assert.equal(spriteAnimations.length, 6);

    reducedMotion.matches = true;
    enter('mouse');
    assert.equal(spriteAnimations.length, 6);
    assert.equal(amountAnimations.at(-1).timing.delay, 800);
    assert.ok(amountAnimations.at(-1).frames.every((frame) => !frame.transform));
  } finally {
    if (originalMatchMedia) globalThis.matchMedia = originalMatchMedia;
    else delete globalThis.matchMedia;
  }
});
