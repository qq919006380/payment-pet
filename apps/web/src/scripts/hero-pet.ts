import { createCoinFaces } from '@payment-pet/pet-visuals/coin-art';
import { PANCAKE_THEME, type PetAnimation } from '@payment-pet/pet-visuals/theme';

const amountFrames: Keyframe[] = [
  { offset: 0, opacity: 0, transform: 'translateY(.45em) scale(.92)', easing: 'ease-out' },
  { offset: .18, opacity: 1, transform: 'translateY(0) scale(1.02)', easing: 'ease-out' },
  { offset: .67, opacity: 1, transform: 'translateY(-.24em) scale(1)' },
  { offset: 1, opacity: 0, transform: 'translateY(-.65em) scale(1)' },
];

function prepareCoins(layer: HTMLElement): void {
  if (layer.childElementCount) return;

  const face = createCoinFaces('$').front.toDataURL();
  layer.style.setProperty('--coin-face', `url("${face}")`);
  const coins = Array.from({ length: 38 }, (_, index) => {
    const coin = document.createElement('span');
    const spread = (index * 23 % 41 / 40 - .5) * 94;

    coin.className = 'hero-coin';
    coin.style.setProperty('--coin-x', `${spread}cqw`);
    coin.style.setProperty('--coin-top', `${-43 + index * 13 % 41}cqh`);
    coin.style.setProperty('--coin-drift', `${spread + index * 7 % 13 - 6}cqw`);
    coin.style.setProperty('--coin-delay', `${index * 17 % 41 * 13}ms`);
    coin.style.setProperty('--coin-time', `${1810 + index * 41 % 650}ms`);
    coin.style.setProperty('--coin-size', `${18 + index * 11 % 18}px`);
    return coin;
  });
  layer.append(...coins);
}

function spriteSequence(animation: PetAnimation): { frames: Keyframe[]; duration: number } {
  const { columns, rows, animations } = PANCAKE_THEME;
  const { row, durationsMs } = animations[animation];
  const duration = durationsMs.reduce<number>((total, time) => total + time, 0);
  const y = `${row / (rows - 1) * 100}%`;
  let elapsed = 0;
  const frames: Keyframe[] = durationsMs.map((time, index) => {
    const offset = elapsed / duration;
    elapsed += time;
    return { offset, backgroundPosition: `${index / (columns - 1) * 100}% ${y}`, easing: 'steps(1, end)' };
  });
  frames.push({ ...frames.at(-1), offset: 1 });
  return { frames, duration };
}

export function mountHeroPet(pet: HTMLButtonElement, layer: HTMLElement, sound: HTMLAudioElement | null): void {
  const sprite = pet.querySelector<HTMLElement>('.hero-pet-sprite');
  const amount = pet.querySelector<HTMLElement>('.hero-pet-amount');
  if (!sprite || !amount) return;

  const jump = spriteSequence('jumping');
  const wave = spriteSequence('waving');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let celebrationAnimations: Animation[] = [];
  let soundEnabled = false;

  const celebrate = (playSound: boolean): void => {
    prepareCoins(layer);

    const petBounds = pet.getBoundingClientRect();
    const screen = layer.getBoundingClientRect();
    layer.style.setProperty('--pet-x', `${petBounds.left + petBounds.width / 2 - screen.left - screen.width / 2}px`);
    layer.style.setProperty('--pet-y', `${petBounds.top + petBounds.height * .53 - screen.top - screen.height / 2}px`);
    layer.classList.remove('is-celebrating');
    void layer.offsetWidth;
    layer.classList.add('is-celebrating');

    for (const animation of celebrationAnimations) animation.cancel();
    const revealAt = layer.getAnimations({ subtree: true }).reduce((latest, animation) => {
      const endTime = animation.effect?.getComputedTiming().endTime;
      return typeof endTime === 'number' ? Math.max(latest, endTime) : latest;
    }, 0);
    const fadeFrames = reducedMotion.matches ? amountFrames.map(({ opacity, offset }) => ({ opacity, offset })) : amountFrames;
    celebrationAnimations = [amount.animate(fadeFrames, { delay: revealAt, duration: 1450 })];
    if (!reducedMotion.matches) {
      celebrationAnimations.push(sprite.animate(jump.frames, jump.duration));
      celebrationAnimations.push(sprite.animate(wave.frames, { delay: revealAt, duration: wave.duration }));
    }

    if (playSound && sound) {
      sound.currentTime = 0;
      void sound.play().then(() => {
        soundEnabled = true;
      }).catch((error: DOMException) => {
        if (error.name !== 'AbortError') soundEnabled = false;
      });
    }
  };

  pet.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse') celebrate(soundEnabled);
  });
  pet.addEventListener('click', () => celebrate(true));
}
