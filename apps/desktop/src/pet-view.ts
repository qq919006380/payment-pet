import { PANCAKE_THEME, animationFrame, type PetAnimation } from '@payment-pet/pet-visuals/theme';
import { createCoinFaces, drawCoin, mirrorCoinSize, type CoinFaces } from '@payment-pet/pet-visuals/coin-art';
import { opaqueHitRegions, placeHitRegions, type HitRegion } from './pet-hit-regions.ts';

interface Coin { x: number; y: number; vx: number; vy: number; life: number; spin: number; tilt: number; faces: CoinFaces }

type Facing = -1 | 0 | 1;

interface Popper {
  angle: number;
  facing: Facing;
  gripX: number;
  preparedAt: number;
  firedAt?: number;
}

interface PopperPose {
  x: number;
  y: number;
  angle: number;
  visibility: number;
  behindPet: boolean;
  petX: number;
  petY: number;
  extension: number;
  turn: number;
}

interface GripSprites {
  front: HTMLCanvasElement;
  left: HTMLCanvasElement;
  right: HTMLCanvasElement;
  leftPaw: HTMLCanvasElement;
  rightPaw: HTMLCanvasElement;
}

interface GripPaw { x: number; y: number; angle: number }
interface GripBody { image: HTMLCanvasElement; x: number; y: number; width: number }

const VIEW_WIDTH = 640;
const VIEW_HEIGHT = 500;
const MAX_PIXEL_DENSITY = 4;
const PET_LEFT = 160;
const PET_TOP = 70;
const PET_WIDTH = 320;
const PET_HEIGHT = 347;
const GRIP_OFFSET_X = 102;
const FRONT_GRIP_OFFSET_X = 105;
const GRIP_Y = 315;
const POPPER_LENGTH = 105;
const POPPER_HOLD_MS = 940;
const POPPER_STOW_MS = 325;
const hitShapeSample = { width: 76, height: 42 };
const minimumPoseReportMs = 48;

export const popperAimAnchor = { anchorX: .5, anchorY: GRIP_Y / VIEW_HEIGHT };
export const popperGripOffsetX = GRIP_OFFSET_X / VIEW_WIDTH;
export const popperBarrelLengthX = POPPER_LENGTH / VIEW_WIDTH;
export const popperWindupMs = 450;

// The outlines follow the transparent gaps between the paws and torso in the selected poses.
// Their coordinates refer to the 2× desktop atlas cell.
const FRONT_PAWS = [
  'M 0 272 L 43 274 L 53 280 L 59 288 L 63 296 L 69 309 L 73 335 H 0 Z',
  'M 384 273 H 343 L 328 280 L 323 285 L 320 291 L 316 301 L 313 314 V 335 H 384 Z',
] as const;
const LEFT_PAWS = [
  'M 0 230 L 47 230 L 60 235 L 62 244 L 65 248 L 67 252 L 70 260 L 72 278 L 76 284 H 0 Z',
  'M 384 282 H 324 L 316 288 L 315 296 L 311 304 L 307 316 L 309 342 H 384 Z',
] as const;
const RIGHT_PAWS = [
  'M 0 272 H 55 L 66 278 L 71 285 L 74 292 L 77 300 L 74 314 L 68 328 H 0 Z',
  'M 384 251 H 334 L 327 256 L 327 260 L 323 268 L 319 276 L 316 280 L 313 288 L 312 305 H 384 Z',
] as const;

function easeProgress(progress: number): number {
  const t = Math.max(0, Math.min(1, progress));
  return t * t * (3 - 2 * t);
}

function popperMouth(angle: number, gripX: number): { x: number; y: number } {
  return { x: gripX + Math.cos(angle) * POPPER_LENGTH, y: GRIP_Y + Math.sin(angle) * POPPER_LENGTH };
}

function popperPose(popper: Popper, time: number): PopperPose {
  const elapsed = popper.firedAt === undefined ? 0 : time - popper.firedAt;
  const extension = popper.firedAt === undefined
    ? easeProgress((time - popper.preparedAt) / popperWindupMs)
    : 1 - easeProgress((elapsed - POPPER_HOLD_MS) / POPPER_STOW_MS);
  const tucked = 1 - extension;
  const side = popper.facing || 1;
  const dip = Math.sin(extension * Math.PI) * 11;
  const recoil = -13 * Math.sin(Math.PI * Math.min(1, Math.max(0, elapsed / 200)));
  const turn = popper.facing === 0 ? 0 : easeProgress((extension - .08) / .78);
  return {
    x: popper.gripX - tucked * 68 * side + Math.cos(popper.angle) * recoil,
    y: GRIP_Y + tucked * 23 + Math.sin(popper.angle) * recoil,
    angle: popper.angle + side * tucked * 1.57,
    visibility: Math.min(1, extension * 2.2),
    behindPet: extension < .5,
    petX: side * -dip + Math.cos(popper.angle) * recoil * .55,
    petY: dip - extension * 4 + Math.sin(popper.angle) * recoil * .55,
    extension,
    turn,
  };
}

function gripSprites(image: HTMLImageElement, width: number, height: number): GripSprites {
  const scaleX = width / (PANCAKE_THEME.width * 2);
  const scaleY = height / (PANCAKE_THEME.height * 2);
  function body(animation: PetAnimation, frame: number, cuts: readonly string[]): HTMLCanvasElement {
    const sprite = document.createElement('canvas');
    sprite.width = width;
    sprite.height = height;
    const context = sprite.getContext('2d')!;
    context.drawImage(image, frame * width, PANCAKE_THEME.animations[animation].row * height, width, height, 0, 0, width, height);
    context.globalCompositeOperation = 'destination-out';
    context.scale(scaleX, scaleY);
    for (const cut of cuts) context.fill(new Path2D(cut));
    return sprite;
  }
  function paw(left: number, cut: string): HTMLCanvasElement {
    const top = 263;
    const cropWidth = 77;
    const cropHeight = 73;
    const sprite = document.createElement('canvas');
    sprite.width = Math.round(cropWidth * scaleX);
    sprite.height = Math.round(cropHeight * scaleY);
    const context = sprite.getContext('2d')!;
    context.setTransform(scaleX, 0, 0, scaleY, -left * scaleX, -top * scaleY);
    context.clip(new Path2D(cut));
    context.drawImage(image, 0, 0, width, height, 0, 0, PANCAKE_THEME.width * 2, PANCAKE_THEME.height * 2);
    return sprite;
  }
  return {
    front: body('idle', 0, FRONT_PAWS),
    left: body('running-left', 0, LEFT_PAWS),
    right: body('running-right', 7, RIGHT_PAWS),
    leftPaw: paw(0, FRONT_PAWS[0]),
    rightPaw: paw(PANCAKE_THEME.width * 2 - 77, FRONT_PAWS[1]),
  };
}

function gripPaw(pose: PopperPose, side: -1 | 1, near: boolean): GripPaw {
  const restX = VIEW_WIDTH / 2 + side * 129 + pose.petX;
  const restY = GRIP_Y + 6 + pose.petY;
  const gripProgress = near ? easeProgress((pose.extension - .06) / .62) : easeProgress((pose.extension - .31) / .42);
  const axial = near ? 5 : 37;
  const across = side * (near ? 16 : 16.5);
  const heldX = pose.x + Math.cos(pose.angle) * axial - Math.sin(pose.angle) * across;
  const heldY = pose.y + Math.sin(pose.angle) * axial + Math.cos(pose.angle) * across;
  const comingAround = Math.sin(gripProgress * Math.PI) * (near ? 9 : 28);
  return {
    x: restX + (heldX - restX) * gripProgress,
    y: restY + (heldY - restY) * gripProgress - comingAround,
    angle: Math.sin(pose.angle) * -.53 * gripProgress,
  };
}

function drawGripPaw(ctx: CanvasRenderingContext2D, sprite: HTMLCanvasElement, paw: GripPaw): void {
  ctx.save();
  ctx.translate(paw.x, paw.y);
  ctx.rotate(paw.angle);
  ctx.drawImage(sprite, -32, -30, 64, 61);
  ctx.restore();
}

function gripBody(sprites: GripSprites, pose: PopperPose, facing: Facing): GripBody {
  const image = pose.turn <= .5 ? sprites.front : facing < 0 ? sprites.left : sprites.right;
  const width = PET_WIDTH * (1 - Math.sin(Math.PI * pose.turn) * .14);
  return { image, x: VIEW_WIDTH / 2 + pose.petX - width / 2, y: PET_TOP + pose.petY, width };
}

function pawHitRegion(paw: GripPaw): HitRegion {
  // The painted paw sits in the middle of its transparent crop, slightly below its pivot.
  const cosine = Math.cos(paw.angle);
  const sine = Math.sin(paw.angle);
  const x = paw.x - 4 * sine;
  const y = paw.y + 4 * cosine;
  const halfWidth = Math.hypot(18 * cosine, 20 * sine);
  const halfHeight = Math.hypot(18 * sine, 20 * cosine);
  return [1, (x - halfWidth) / VIEW_WIDTH, (y - halfHeight) / VIEW_HEIGHT,
    (x + halfWidth) / VIEW_WIDTH, (y + halfHeight) / VIEW_HEIGHT];
}

function drawPopper(ctx: CanvasRenderingContext2D, pose: PopperPose): void {
  ctx.save();
  ctx.translate(pose.x, pose.y);
  ctx.rotate(pose.angle);
  ctx.globalAlpha = pose.visibility;
  ctx.beginPath();
  ctx.moveTo(-15, -11);
  ctx.quadraticCurveTo(29, -19, POPPER_LENGTH, -29);
  ctx.lineTo(POPPER_LENGTH, 29);
  ctx.quadraticCurveTo(29, 19, -15, 11);
  ctx.quadraticCurveTo(-23, 0, -15, -11);
  ctx.closePath();
  const wrapping = ctx.createLinearGradient(0, -29, 0, 29);
  wrapping.addColorStop(0, '#bd473f');
  wrapping.addColorStop(.27, '#ff9575');
  wrapping.addColorStop(.49, '#f76e56');
  wrapping.addColorStop(1, '#a13732');
  ctx.fillStyle = wrapping;
  ctx.fill();
  ctx.strokeStyle = '#8b362e';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.save();
  ctx.clip();
  const foil = ctx.createLinearGradient(0, -29, 0, 29);
  foil.addColorStop(0, '#9a531e');
  foil.addColorStop(.27, '#fff1b6');
  foil.addColorStop(.57, '#f0aa44');
  foil.addColorStop(1, '#a45b20');
  ctx.fillStyle = foil;
  ctx.fillRect(-18, -29, 14, 58);
  ctx.fillRect(14, -29, 5, 58);
  ctx.fillRect(87, -29, 9, 58);
  ctx.fillStyle = '#ffe09a';
  ctx.beginPath();
  ctx.moveTo(54, -13);
  ctx.quadraticCurveTo(56, -2, 68, 0);
  ctx.quadraticCurveTo(56, 2, 54, 13);
  ctx.quadraticCurveTo(52, 2, 40, 0);
  ctx.quadraticCurveTo(52, -2, 54, -13);
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.ellipse(POPPER_LENGTH, 0, 7, 29, 0, 0, Math.PI * 2);
  ctx.fillStyle = foil;
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(POPPER_LENGTH + .5, 0, 4.8, 22.4, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#552b24';
  ctx.fill();
  ctx.restore();
}

export class PetView {
  private image = new Image();
  private animation: PetAnimation = 'idle';
  private started = performance.now();
  private celebrateUntil = 0;
  private popper: Popper | undefined;
  private sprites: GripSprites | undefined;
  private coins: Coin[] = [];
  private frame = 0;
  private reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private ready = false;
  private scale = 1;
  private cellWidth = 0;
  private cellHeight = 0;
  private hitSampler: CanvasRenderingContext2D | undefined;
  private hitAtlas = new Map<number, HitRegion[]>();
  private hitBodies = new WeakMap<HTMLCanvasElement, HitRegion[]>();
  private lastHitFrame: number | undefined;
  private lastHitPose: { body: GripBody; near: GripPaw; far: GripPaw } | undefined;
  private nextPoseReport = 0;
  private context: CanvasRenderingContext2D;
  constructor(private canvas: HTMLCanvasElement, imageUrl: string,
    private readonly onHitRegions?: (regions: readonly HitRegion[]) => void) {
    this.context = canvas.getContext('2d')!;
    this.context.imageSmoothingQuality = 'high';
    this.image.onload = () => {
      this.cellWidth = this.image.naturalWidth / PANCAKE_THEME.columns;
      this.cellHeight = this.image.naturalHeight / PANCAKE_THEME.rows;
      this.ready = true;
    };
    this.image.src = imageUrl;
    requestAnimationFrame(time => this.draw(time));
  }
  setScale(scale: number): void { this.scale = scale; }
  isReady(): boolean { return this.ready; }
  prefersReducedMotion(): boolean { return this.reduced.matches; }
  setAnimation(animation: PetAnimation): void {
    if (animation !== this.animation) { this.animation = animation; this.started = performance.now(); }
  }
  reset(): void { this.celebrateUntil = 0; this.popper = undefined; this.coins = []; }
  /** Returns the barrel mouth as fractions of the pet canvas once the popper is aimed. */
  prepareShower(targetAngle: number, facing: Facing): { anchorX: number; anchorY: number } {
    this.reset();
    return this.retargetShower(targetAngle, facing);
  }
  /** Updates the aim and the barrel mouth coordinates while preserving the animation timing. */
  retargetShower(targetAngle: number, facing: Facing): { anchorX: number; anchorY: number } {
    const angle = Number.isFinite(targetAngle) ? targetAngle : -Math.PI / 2;
    const gripX = VIEW_WIDTH / 2 + (facing === 0 ? FRONT_GRIP_OFFSET_X : GRIP_OFFSET_X * facing);
    if (!this.reduced.matches) {
      const { preparedAt = performance.now(), firedAt } = this.popper ?? {};
      this.popper = { angle, facing, gripX, preparedAt, firedAt };
    }
    const { x, y } = popperMouth(angle, gripX);
    return { anchorX: x / VIEW_WIDTH, anchorY: y / VIEW_HEIGHT };
  }
  celebrate(durationMs: number): void {
    this.coins = [];
    this.started = performance.now();
    this.celebrateUntil = this.started + Math.min(durationMs, 5000);
    if (this.popper) this.popper.firedAt = this.started;
  }
  showLocalCoins(symbols: readonly string[] = []): void {
    if (this.reduced.matches || performance.now() >= this.celebrateUntil) return;
    const { angle, gripX } = this.popper ?? { angle: -Math.PI / 2, gripX: VIEW_WIDTH / 2 };
    const { x, y } = popperMouth(angle, gripX);
    const faces = (symbols.length === 0 ? [''] : [...new Set(symbols)]).map(createCoinFaces);
    for (let index = 0; index < 42; index++) {
      const direction = angle + (Math.random() - .5) * .95;
      const speed = 5 + Math.random() * 6;
      this.coins.push({ x, y, vx: Math.cos(direction) * speed, vy: Math.sin(direction) * speed,
        life: 65 + Math.random() * 45, spin: Math.random() * Math.PI, tilt: (Math.random() - .5) * .5,
        faces: faces[index % faces.length]! });
    }
  }
  private readHitShape(source: CanvasImageSource, x: number, y: number, width: number, height: number): HitRegion[] {
    let sampler = this.hitSampler;
    if (!sampler) {
      const canvas = document.createElement('canvas');
      canvas.width = hitShapeSample.width;
      canvas.height = hitShapeSample.height;
      sampler = canvas.getContext('2d', { willReadFrequently: true })!;
      this.hitSampler = sampler;
    }
    const sample = hitShapeSample;
    try {
      sampler.clearRect(0, 0, sample.width, sample.height);
      sampler.drawImage(source, x, y, width, height, 0, 0, sample.width, sample.height);
      return opaqueHitRegions(sampler.getImageData(0, 0, sample.width, sample.height));
    } catch {
      this.hitSampler = undefined;
      return [[1, .14, .19, .86, .84]];
    }
  }
  private reportAtlasHitRegions(row: number, column: number): void {
    const frame = row * PANCAKE_THEME.columns + column;
    if (!this.onHitRegions || this.lastHitFrame === frame) return;
    this.lastHitFrame = frame;
    this.lastHitPose = undefined;
    let regions = this.hitAtlas.get(frame);
    if (!regions) {
      regions = placeHitRegions(this.readHitShape(this.image, column * this.cellWidth, row * this.cellHeight,
        this.cellWidth, this.cellHeight), PET_LEFT / VIEW_WIDTH, PET_TOP / VIEW_HEIGHT,
      PET_WIDTH / VIEW_WIDTH, PET_HEIGHT / VIEW_HEIGHT);
      this.hitAtlas.set(frame, regions);
    }
    this.onHitRegions(regions);
  }
  private reportGripHitRegions(body: GripBody, near: GripPaw, far: GripPaw, time: number): void {
    if (!this.onHitRegions || (this.lastHitPose && time < this.nextPoseReport)) return;
    const previous = this.lastHitPose;
    const moved = (a: GripPaw, b: GripPaw) => Math.abs(a.x - b.x) >= 1 || Math.abs(a.y - b.y) >= 1 || Math.abs(a.angle - b.angle) >= .03;
    if (previous && previous.body.image === body.image
        && Math.abs(previous.body.x - body.x) < 1 && Math.abs(previous.body.y - body.y) < 1
        && Math.abs(previous.body.width - body.width) < 1 && !moved(near, previous.near) && !moved(far, previous.far)) return;
    this.lastHitFrame = undefined;
    this.lastHitPose = { body, near, far };
    this.nextPoseReport = time + minimumPoseReportMs;
    let regions = this.hitBodies.get(body.image);
    if (!regions) {
      regions = this.readHitShape(body.image, 0, 0, body.image.width, body.image.height);
      this.hitBodies.set(body.image, regions);
    }
    this.onHitRegions([...placeHitRegions(regions, body.x / VIEW_WIDTH, body.y / VIEW_HEIGHT,
      body.width / VIEW_WIDTH, PET_HEIGHT / VIEW_HEIGHT), pawHitRegion(near), pawHitRegion(far)]);
  }
  private draw(time: number): void {
    const ctx = this.context;
    const density = Math.min(MAX_PIXEL_DENSITY, this.scale * window.devicePixelRatio);
    const width = Math.round(VIEW_WIDTH / 2 * density);
    const height = Math.round(VIEW_HEIGHT / 2 * density);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      ctx.imageSmoothingQuality = 'high';
    }
    const scaleX = width / VIEW_WIDTH;
    const scaleY = height / VIEW_HEIGHT;
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.clearRect(0, 0, VIEW_WIDTH, VIEW_HEIGHT);
    const celebrating = time < this.celebrateUntil;
    if (this.popper?.firedAt !== undefined && !celebrating) this.popper = undefined;
    const popper = this.ready && !this.reduced.matches ? this.popper : undefined;
    const activePopper = popper && (popper.firedAt === undefined || time < popper.firedAt + POPPER_HOLD_MS + POPPER_STOW_MS)
      ? popper
      : undefined;
    if (activePopper) {
      const pose = popperPose(activePopper, time);
      const sprites = this.sprites ??= gripSprites(this.image, this.cellWidth, this.cellHeight);
      const side = activePopper.facing || 1;
      const nearPaw = side > 0 ? sprites.rightPaw : sprites.leftPaw;
      const farPaw = side > 0 ? sprites.leftPaw : sprites.rightPaw;
      const near = gripPaw(pose, side, true);
      const far = gripPaw(pose, side === 1 ? -1 : 1, false);
      const body = gripBody(sprites, pose, activePopper.facing);
      if (pose.behindPet) {
        drawPopper(ctx, pose);
        drawGripPaw(ctx, nearPaw, near);
      }
      ctx.save();
      ctx.shadowColor = '#4a220d25'; ctx.shadowBlur = 16 * scaleY; ctx.shadowOffsetY = 12 * scaleY;
      ctx.drawImage(body.image, body.x, body.y, body.width, PET_HEIGHT);
      ctx.restore();
      if (!pose.behindPet) drawPopper(ctx, pose);
      drawGripPaw(ctx, farPaw, far);
      if (!pose.behindPet) drawGripPaw(ctx, nearPaw, near);
      this.reportGripHitRegions(body, near, far, time);
    } else if (this.ready) {
      const animation = celebrating && !this.reduced.matches ? 'jumping' : this.animation;
      const track = PANCAKE_THEME.animations[animation];
      const column = this.reduced.matches ? 0 : animationFrame(animation, time - this.started);
      ctx.save();
      ctx.shadowColor = '#4a220d25'; ctx.shadowBlur = 16 * scaleY; ctx.shadowOffsetY = 12 * scaleY;
      ctx.drawImage(this.image, column * this.cellWidth, track.row * this.cellHeight, this.cellWidth, this.cellHeight,
        PET_LEFT, PET_TOP, PET_WIDTH, PET_HEIGHT);
      ctx.restore();
      this.reportAtlasHitRegions(track.row, column);
    }
    if (this.frame && !this.reduced.matches) {
      const step = Math.min(2, (time - this.frame) / 16.667);
      for (const coin of this.coins) {
        coin.x += coin.vx * step; coin.y += coin.vy * step; coin.vy += .19 * step; coin.life -= step; coin.spin += .13 * step;
        drawCoin(ctx, coin.faces, coin.x, coin.y, 11 * mirrorCoinSize, Math.cos(coin.spin), coin.tilt, Math.min(1, coin.life / 20));
      }
      this.coins = this.coins.filter(coin => coin.life > 0 && coin.y < 510);
    }
    this.frame = time; requestAnimationFrame(next => this.draw(next));
  }
}
