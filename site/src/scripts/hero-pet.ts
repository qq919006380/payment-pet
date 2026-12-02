import { createCoinFaces } from '../../../src/coin-art.ts';
import { PANCAKE_THEME } from '../../../src/theme.ts';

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

export function mountHeroPet(pet: HTMLButtonElement, layer: HTMLElement, sound: HTMLAudioElement | null): void {
  const sprite = pet.querySelector<HTMLElement>('.hero-pet-sprite');
  if (!sprite) return;

  const { columns, rows, animations } = PANCAKE_THEME;
  const { row, durationsMs } = animations.jumping;
  const jumpDuration = durationsMs.reduce<number>((total, duration) => total + duration, 0);
  const jumpRow = `${row / (rows - 1) * 100}%`;
  let elapsed = 0;
  const jumpFrames: Keyframe[] = durationsMs.map((duration, index) => {
    const offset = elapsed / jumpDuration;
    elapsed += duration;
    return { offset, backgroundPosition: `${index / (columns - 1) * 100}% ${jumpRow}`, easing: 'steps(1, end)' };
  });
  jumpFrames.push({ ...jumpFrames.at(-1), offset: 1 });

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let jump: Animation | undefined;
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

    jump?.cancel();
    if (!reducedMotion.matches) jump = sprite.animate(jumpFrames, jumpDuration);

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
