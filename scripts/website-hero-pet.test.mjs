import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mountHeroPet } from '../site/src/scripts/hero-pet.ts';

test('the home pet launches from its position in the viewport and enables sound on click', async () => {
  const originalMatchMedia = globalThis.matchMedia;
  const reducedMotion = { matches: false };
  globalThis.matchMedia = () => reducedMotion;

  try {
    let jumps = 0;
    const sprite = { animate: () => { jumps += 1; return { cancel() {} }; } };
    const pet = Object.assign(new EventTarget(), {
      querySelector: () => sprite,
      getBoundingClientRect: () => ({ left: 40, top: 600, width: 190, height: 200 }),
    });
    const css = new Map();
    const classes = new Set();
    const layer = {
      childElementCount: 38,
      classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
      style: { setProperty: (key, value) => css.set(key, value) },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 900 }),
      offsetWidth: 390,
    };
    const playedAt = [];
    const sound = { currentTime: 3.7, play: async () => { playedAt.push(sound.currentTime); } };
    const enter = (pointerType) => pet.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType }));
    mountHeroPet(pet, layer, sound);

    enter('touch');
    assert.equal(jumps, 0);

    enter('mouse');
    assert.equal(jumps, 1);
    assert.deepEqual(playedAt, []);
    assert.equal(css.get('--pet-x'), '-60px');
    assert.equal(css.get('--pet-y'), '256px');
    assert.ok(classes.has('is-celebrating'));

    pet.dispatchEvent(new Event('click'));
    await Promise.resolve();
    sound.currentTime = 3.7;
    enter('mouse');
    assert.deepEqual(playedAt, [0, 0]);
    assert.equal(jumps, 3);

    reducedMotion.matches = true;
    enter('mouse');
    assert.equal(jumps, 3);
  } finally {
    if (originalMatchMedia) globalThis.matchMedia = originalMatchMedia;
    else delete globalThis.matchMedia;
  }
});
