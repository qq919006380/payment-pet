import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createCoinFaces, drawCoin, mirrorCoinSize, type CoinFaces } from '@payment-pet/pet-visuals/coin-art';
import { messages, type Language } from './i18n.ts';
import './coin-shower.css';

interface Effect {
  originX: number;
  originY: number;
  angle: number;
  durationMs: number;
  symbols: string[];
  amounts: string[];
  preview: boolean;
  language: Language;
}

interface Point { x: number; y: number }
interface Coin {
  launch: Point;
  spread: Point;
  landing: Point;
  delay: number;
  end: number;
  size: number;
  spin: number;
  turns: number;
  tilt: number;
  faces: CoinFaces;
}
interface Shower { origin: Point; durationMs: number; started: number; coins: Coin[] }
const MAX_DURATION = 5000;
const MAX_PIXELS = 6_000_000;
const AMOUNT_REVEAL = .66;
const COIN_END = .79;
const SYMBOL_LIMIT = 32;
const canvas = document.querySelector<HTMLCanvasElement>('#coins')!;
const totals = document.querySelector<HTMLElement>('#totals')!;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const random = (low: number, high: number) => low + Math.random() * (high - low);
let frame = 0;
let active: Shower | undefined;
let language: Language = 'zh';
let previewLabel: HTMLDivElement | undefined;

function hideAmounts(): void {
  totals.hidden = true;
  previewLabel = undefined;
  totals.replaceChildren();
}

function stop(): void {
  cancelAnimationFrame(frame);
  frame = 0;
  active = undefined;
  canvas.width = 1;
  canvas.height = 1;
  hideAmounts();
}

function renderAmounts(effect: Effect): void {
  if (!Array.isArray(effect.amounts)) return;
  const amounts = effect.amounts.filter((value): value is string => typeof value === 'string' && value.trim() !== '');
  if (!amounts.length) return;
  totals.style.setProperty('--amount-rows', String(amounts.length));

  const addLine = (style: string, text = ''): HTMLDivElement => {
    const line = document.createElement('div');
    line.className = style;
    line.textContent = text.slice(0, 96);
    totals.append(line);
    return line;
  };
  if (effect.preview) previewLabel = addLine('preview-heading');
  for (const amount of amounts) addLine('amount-value', amount);
}

function applyLanguage(next: Language): void {
  if (next === 'en' || next === 'zh') language = next;
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  if (previewLabel) previewLabel.textContent = messages[language].preview;
}

function mintCoins(origin: Point, angle: number, symbols: string[]): Coin[] {
  const currencies = Array.isArray(symbols)
    ? [...new Set(symbols.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .map(symbol => symbol.trim().slice(0, 8)))].slice(0, SYMBOL_LIMIT)
    : [];
  if (!currencies.length) currencies.push('');
  const faces = currencies.map(createCoinFaces);
  const width = Math.max(1, window.innerWidth);
  const height = Math.max(1, window.innerHeight);
  const count = Math.max(84, Math.min(146, Math.round(width * height / 18000)));

  return Array.from({ length: count }, (_, index): Coin => {
    const targetX = (index + Math.random()) / count * 1.16 - .08;
    const force = Math.min(width, height) * random(.19, .36);
    const direction = angle + random(-.14, .14);
    return {
      launch: { x: origin.x + Math.cos(direction) * force / width,
        y: origin.y + Math.sin(direction) * force / height },
      spread: { x: targetX + .3 * (targetX - .5), y: random(-1.12, .18) },
      landing: { x: targetX, y: random(1.04, 1.23) },
      delay: random(0, .105),
      end: random(.54, COIN_END),
      size: random(.65, 1.22),
      spin: random(-.8, .8),
      turns: random(8, 18) * (index % 2 ? 1 : -1),
      tilt: random(-.7, .7),
      faces: faces[index % faces.length],
    };
  });
}

function draw(context: CanvasRenderingContext2D, now: number): void {
  const shower = active;
  if (!shower) return;
  const elapsed = Math.max(0, now - shower.started) / shower.durationMs;
  if (elapsed >= 1) { stop(); return; }
  if ((reduced.matches || elapsed >= AMOUNT_REVEAL) && totals.childElementCount) totals.hidden = false;

  if (!reduced.matches && elapsed < COIN_END && shower.coins.length) {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const density = Math.min(window.devicePixelRatio, 2, Math.sqrt(MAX_PIXELS / (width * height)));
    const pixelWidth = Math.max(1, Math.floor(width * density));
    const pixelHeight = Math.max(1, Math.floor(height * density));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    context.clearRect(0, 0, width, height);
    const scale = mirrorCoinSize * Math.max(.7, Math.min(1.25, Math.min(width, height) / 970));

    for (const coin of shower.coins) {
      const progress = (elapsed - coin.delay) / (coin.end - coin.delay);
      if (progress <= 0 || progress >= 1) continue;
      const rest = 1 - progress;
      const start = rest ** 3;
      const launch = 3 * rest ** 2 * progress;
      const spread = 3 * rest * progress ** 2;
      const end = progress ** 3;
      const x = width * (start * shower.origin.x + launch * coin.launch.x + spread * coin.spread.x + end * coin.landing.x);
      const y = height * (start * shower.origin.y + launch * coin.launch.y + spread * coin.spread.y + end * coin.landing.y);
      if (x > -40 && x < width + 40 && y > -40 && y < height + 40) {
        const turn = Math.cos(coin.spin + progress * coin.turns);
        const opacity = Math.min(1, progress * 18, (1 - progress) * 10);
        drawCoin(context, coin.faces, x, y, coin.size * scale * 21, turn, coin.tilt + progress * .6, opacity);
      }
    }
  } else if (canvas.width > 1 || canvas.height > 1) {
    canvas.width = 1;
    canvas.height = 1;
  }
  frame = requestAnimationFrame(time => draw(context, time));
}

function play(context: CanvasRenderingContext2D, effect: Effect): void {
  if (!effect || ![effect.originX, effect.originY, effect.angle, effect.durationMs].every(Number.isFinite)
    || effect.originX < 0 || effect.originX > 1 || effect.originY < 0 || effect.originY > 1 || effect.durationMs <= 0) return;
  stop();
  renderAmounts(effect);
  applyLanguage(effect.language);
  if (reduced.matches && totals.childElementCount) totals.hidden = false;
  const origin = { x: effect.originX, y: effect.originY };
  active = { origin, durationMs: Math.min(effect.durationMs, MAX_DURATION), started: performance.now(),
    coins: reduced.matches ? [] : mintCoins(origin, effect.angle, effect.symbols) };
  frame = requestAnimationFrame(time => draw(context, time));
}

const context = canvas.getContext('2d');
if (context) {
  const target = { target: 'coin-shower' };
  await listen<Language>('coin-shower-language-setting', ({ payload }) => applyLanguage(payload), target);
  await listen<Effect>('coin-shower-effect', ({ payload }) => play(context, payload), target);
  await listen('coin-shower-hide-amounts', hideAmounts, target);
  await listen('coin-shower-stop', stop, target);
  window.addEventListener('pagehide', stop);
  await invoke('coin_shower_ready');
}
