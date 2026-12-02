export type HitRegion = [kind: 0 | 1, left: number, top: number, right: number, bottom: number];

const spriteRegionLimit = 64;
const precision = 4096;

/** Represents adjacent opaque pixels as horizontal bands, joining bands of identical width. */
export function opaqueHitRegions({ data, width, height }: ImageData): HitRegion[] {
  const regions: HitRegion[] = [];
  let previous = new Map<number, HitRegion>();
  for (let y = 0; y < height; y++) {
    const current = new Map<number, HitRegion>();
    const opaque = (column: number) => data[(y * width + column) * 4 + 3]! >= 112;
    for (let x = 0; x < width;) {
      if (!opaque(x)) { x++; continue; }
      const left = x++;
      while (x < width && opaque(x)) x++;
      const key = left * (width + 1) + x;
      let region = previous.get(key);
      if (region) region[4] = (y + 1) / height;
      else {
        region = [0, left / width, y / height, x / width, (y + 1) / height];
        regions.push(region);
      }
      current.set(key, region);
    }
    previous = current;
  }

  if (regions.length <= spriteRegionLimit) return regions;
  const area = ([, left, top, right, bottom]: HitRegion) => (right - left) * (bottom - top);
  return regions.sort((a, b) => area(b) - area(a)).slice(0, spriteRegionLimit);
}

export function placeHitRegions(regions: readonly HitRegion[], left: number, top: number, width: number, height: number): HitRegion[] {
  return regions.map(([kind, x0, y0, x1, y1]) => [
    kind, left + x0 * width, top + y0 * height, left + x1 * width, top + y1 * height,
  ]);
}

function controlHitRegions(control: HTMLElement): HitRegion[] {
  if (control.hidden || (control instanceof HTMLButtonElement && control.disabled)) return [];
  const { left, top, right, bottom, width, height } = control.getBoundingClientRect();
  if (!width || !height) return [];
  const corner = parseFloat(getComputedStyle(control).borderTopLeftRadius) || 0;
  const radius = Math.min(corner * width / control.offsetWidth, width / 2, height / 2);
  if (!radius) return [[0, left, top, right, bottom]];
  const regions: HitRegion[] = [
    [0, left + radius, top, right - radius, bottom],
    [0, left, top + radius, right, bottom - radius],
  ];
  for (const x of new Set([left, right - radius * 2])) {
    for (const y of new Set([top, bottom - radius * 2])) {
      regions.push([1, x, y, x + radius * 2, y + radius * 2]);
    }
  }
  return regions;
}

export function normalizeHitRegions(regions: readonly HitRegion[], width: number, height: number): HitRegion[] {
  if (width <= 0 || height <= 0) return [];
  const snap = (point: number) => Math.round(precision * Math.max(0, Math.min(1, point))) / precision;
  const normalized = regions.map(([kind, left, top, right, bottom]): HitRegion => [
    kind, snap(left / width), snap(top / height), snap(right / width), snap(bottom / height),
  ]);
  return normalized.filter(([, left, top, right, bottom]) => left < right && top < bottom);
}

/** Coalesces rendering and layout changes without queuing stale native cursor masks. */
export function watchPetHitRegions(canvas: HTMLCanvasElement, controls: readonly HTMLElement[], publish: (regions: HitRegion[]) => Promise<unknown>) {
  let mascot: readonly HitRegion[] = [];
  let frame: number | undefined;
  let published: string | undefined;
  let sending = false;
  let dirty = false;

  function refresh(): void {
    dirty = true;
    if (sending || frame !== undefined || document.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (document.hidden) return;
      dirty = false;
      const bounds = canvas.getBoundingClientRect();
      const regions = normalizeHitRegions([
        ...placeHitRegions(mascot, bounds.left, bounds.top, bounds.width, bounds.height),
        ...controls.flatMap(controlHitRegions),
      ], window.innerWidth, window.innerHeight);
      const key = JSON.stringify(regions);
      if (key === published) return;
      sending = true;
      void publish(regions).then(() => { published = key; }).catch(() => {}).finally(() => {
        sending = false;
        if (dirty) refresh();
      });
    });
  }

  const resize = new ResizeObserver(refresh);
  resize.observe(canvas);
  const visibility = new MutationObserver(refresh);
  for (const control of controls) {
    resize.observe(control);
    visibility.observe(control, { attributes: true, attributeFilter: ['hidden', 'disabled'] });
  }
  window.addEventListener('resize', refresh);
  document.addEventListener('visibilitychange', refresh);
  refresh();

  return { refresh, setMascot(regions: readonly HitRegion[]): void { mascot = regions; refresh(); } };
}
