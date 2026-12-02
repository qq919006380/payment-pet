import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { coinCurrencySymbol, formatMoney, type Celebration, type PetMessage, type PetOperation, type PetState } from './connector-protocol.ts';
import { CelebrationQueue } from './celebration-queue.ts';
import { messages, operationNote, stateNote, type Language } from './i18n.ts';
import { watchPetHitRegions } from './pet-hit-regions.ts';
import { PetView, popperAimAnchor, popperBarrelLengthX, popperGripOffsetX, popperWindupMs } from './pet-view.ts';
import sheet from '@payment-pet/pet-visuals/spritesheet.webp?url';
import './style.css';

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const petCanvas = element<HTMLCanvasElement>('pet');
const hitRegions = watchPetHitRegions(petCanvas, [element('details')],
  regions => invoke('update_pet_hit_regions', { regions }));
const view = new PetView(petCanvas, sheet, hitRegions.setMascot);
const amountLimit = 32;
type ShowerMessage = Pick<Celebration, 'durationMs' | 'amounts' | 'count' | 'unavailableAmountCount'>;
type Anchor = typeof popperAimAnchor;
interface ShowerAim { angle: number; facing: -1 | 0 | 1 }
interface AimedShower { anchor: Anchor; angle: number }
interface PaymentPresentation { generation: number; expiresAt: number }
type ShowerStart = 'started' | 'unavailable' | 'blocked';
const uprightAim: ShowerAim = { angle: -Math.PI / 2, facing: 0 };
const celebrations = new CelebrationQueue(presentPayment, previewCoinShower);
let generation = -1;
let language: Language = 'zh';
let showAmount = true;
let currentState: PetState | null = null;
let verifyingEnvironment = false;
let paymentToast = false;
let toastText: (() => string) | null = null;
let toastTimer: ReturnType<typeof setTimeout>;
let amountTimer: ReturnType<typeof setTimeout> | undefined;
const t = () => messages[language];

function toast(message: () => string, payment = false): void {
  paymentToast = payment; toastText = message;
  const target = element('toast'); target.textContent = message(); target.classList.add('visible');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { target.classList.remove('visible'); toastText = null; }, 6000);
}
function clearAmounts(): void { clearTimeout(amountTimer); amountTimer = undefined; element('amounts').replaceChildren(); }
function clearPreview(): void { element('preview-label').hidden = true; }
function clearPaymentToast(): void {
  if (!paymentToast) return;
  clearTimeout(toastTimer); toastText = null; paymentToast = false;
  element('toast').classList.remove('visible'); element('toast').textContent = '';
}
function connection(): void {
  const status = currentState?.status ?? 'initializing';
  const environment = currentState?.context?.environment;
  element('app').dataset.status = verifyingEnvironment ? 'verifying' : status;
  element('app').dataset.environment = environment ?? 'unknown';
  element('test-badge').hidden = environment !== 'test';
  element('test-label').textContent = t().test;
  const note = currentState ? stateNote(currentState, language) : t().notes.initializing;
  const message = verifyingEnvironment ? t().verifying : note;
  const needsConnectionHelp = status === 'auth_required' || status === 'cli_missing' || status === 'cli_incompatible';
  const hint = element('connection-hint');
  hint.hidden = !verifyingEnvironment && !needsConnectionHelp;
  hint.textContent = message;
  const animations = {
    watching: 'idle', initializing: 'review', auth_required: 'waiting', recovering: 'failed',
    cli_missing: 'waiting', cli_incompatible: 'waiting', environment_unverified: 'waiting', sleeping: 'waiting', stopped: 'idle',
  } as const;
  view.setAnimation(verifyingEnvironment ? 'review' : animations[status]);
  const label = verifyingEnvironment ? t().verifying : t().statuses[status];
  element('state-label').textContent = label;
  element('drag-region').setAttribute('aria-label', `Pancake: ${label}. ${t().drag}`);
  element('message').textContent = message;
  element('merchant').textContent = currentState?.context?.merchantId ?? t().merchantUnknown;
  element('environment').textContent = environment === 'prod' ? t().production : environment === 'test' ? t().test : t().environmentUnknown;
  const time = currentState?.checkedAt;
  element('checked').textContent = time ? t().checked(new Date(time).toLocaleTimeString(language === 'zh' ? 'zh-CN' : 'en-US')) : t().polling;
}
function applyLanguage(): void {
  element('preview-label').textContent = t().preview;
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  element('reconnect').textContent = t().reconnect;
  element('export').textContent = t().export;
  element('close-details').setAttribute('aria-label', t().close);
  element('details').setAttribute('aria-label', t().details);
  if (toastText) element('toast').textContent = toastText();
  connection();
}
function windowAnchor(anchor: Anchor): Anchor {
  const bounds = petCanvas.getBoundingClientRect();
  return {
    anchorX: (bounds.left + bounds.width * anchor.anchorX) / window.innerWidth,
    anchorY: (bounds.top + bounds.height * anchor.anchorY) / window.innerHeight,
  };
}
function resolveShowerAim(): Promise<ShowerAim | null> {
  const anchor = windowAnchor(popperAimAnchor);
  const canvasFraction = petCanvas.getBoundingClientRect().width / window.innerWidth;
  return invoke<ShowerAim | null>('coin_shower_aim', {
    ...anchor, gripOffsetX: canvasFraction * popperGripOffsetX, barrelLengthX: canvasFraction * popperBarrelLengthX,
  }).catch(() => null);
}
function waitForPlayback(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}
async function prepareShower(signal: AbortSignal, eligible: () => boolean): Promise<AimedShower | undefined> {
  if (view.prefersReducedMotion()) return { anchor: popperAimAnchor, angle: uprightAim.angle };
  let aim = await resolveShowerAim() ?? uprightAim;
  for (let attempt = 0; attempt < 2 && eligible(); attempt++) {
    view.prepareShower(aim.angle, aim.facing);
    await waitForPlayback(popperWindupMs, signal);
    if (!eligible()) return;
    const latest = await resolveShowerAim() ?? aim;
    if (!eligible()) return;
    if (latest.facing === aim.facing) {
      return { anchor: view.retargetShower(latest.angle, latest.facing), angle: latest.angle };
    }
    aim = latest;
  }
}
function renderLocalAmounts(amounts: readonly string[]): void {
  const target = element('amounts');
  target.style.setProperty('--amount-rows', String(amounts.length));
  for (const amount of amounts) {
    const line = document.createElement('div'); line.className = 'amount-line'; line.textContent = amount;
    target.append(line);
  }
}
function canPresentShower(payment?: PaymentPresentation): Promise<boolean> {
  return invoke<boolean>('coin_shower_can_present', payment ? { ...payment } : {}).catch(() => false);
}
function scheduleLocalAmounts(amounts: readonly string[], delay: number, signal: AbortSignal): void {
  const timer = setTimeout(async () => {
    if (signal.aborted || !rendererVisible() || !showAmount || !await canPresentShower()) return;
    if (!signal.aborted && rendererVisible() && showAmount && amountTimer === timer) renderLocalAmounts(amounts);
  }, delay);
  amountTimer = timer;
}
async function launchShower(message: ShowerMessage, shower: AimedShower, signal: AbortSignal, payment?: PaymentPresentation): Promise<number> {
  const preview = payment === undefined;
  const durationMs = Math.min(message.durationMs + 1000, 5000);
  const reduced = view.prefersReducedMotion();
  const symbols = [...new Set(message.amounts.map(money => coinCurrencySymbol(money.currency)).filter(Boolean))];
  const amounts = showAmount ? message.amounts.slice(0, amountLimit).map(formatMoney) : [];
  const status = !reduced || amounts.length
    ? await invoke<ShowerStart>('start_coin_shower', {
      ...windowAnchor(shower.anchor), angle: shower.angle, durationMs, ...payment, symbols, amounts,
      preview,
    }).catch((): ShowerStart => 'blocked')
    : await canPresentShower(payment) ? 'started' : 'blocked';
  if ((status !== 'started' && status !== 'unavailable') || signal.aborted || !rendererVisible()) return 0;
  if (status === 'unavailable' && !await canPresentShower(payment)) return 0;
  if (signal.aborted || !rendererVisible()) return 0;

  clearPaymentToast();
  view.celebrate(durationMs);
  if (status === 'unavailable') {
    view.showLocalCoins(symbols);
    if (showAmount && amounts.length) scheduleLocalAmounts(amounts, reduced ? 0 : durationMs * .66, signal);
  }
  if (preview) {
    void invoke('play_coin_preview').catch(() => {});
    element('preview-label').textContent = t().preview; element('preview-label').hidden = false;
  }
  else if (showAmount && message.unavailableAmountCount) toast(() => t().unavailable(message.unavailableAmountCount), true);
  else if (!showAmount) toast(() => t().success(message.count), true);
  return durationMs;
}
function rendererVisible(): boolean {
  return document.visibilityState === 'visible' && view.isReady();
}
function reportPresentation(): void {
  void invoke('report_presentation', { rendererVisible: rendererVisible() }).catch(() => {});
}
function resetShower(): void { view.reset(); clearAmounts(); clearPreview(); }
function cancelPresentation(): void { celebrations.cancel(); resetShower(); clearPaymentToast(); }
async function finishShower(signal: AbortSignal): Promise<void> {
  resetShower();
  if (signal.aborted) await invoke('stop_coin_shower').catch(() => {});
}
async function presentPayment(message: Celebration, signal: AbortSignal): Promise<void> {
  const { deliveryId, expiresAt } = message;
  if (!deliveryId || expiresAt === undefined) return;
  const eligible = () => !signal.aborted && rendererVisible() && message.generation === generation && Date.now() <= expiresAt;
  const payment = { generation: message.generation, expiresAt };
  if (!eligible() || !await canPresentShower(payment) || !eligible()) return;
  try {
    const shower = await prepareShower(signal, eligible);
    if (!shower || !eligible()) return;
    const offer = { deliveryId, generation: message.generation };
    const validated = await invoke<boolean | null>('present_celebration', { ...offer, visualStarted: false }).catch(() => null);
    if (validated === null || !eligible()) return;
    const duration = await launchShower(message, shower, signal, payment);
    if (!duration) return;
    if (eligible()) await invoke('present_celebration', { ...offer, visualStarted: true }).catch(() => {});
    await waitForPlayback(duration, signal);
  } finally {
    await finishShower(signal);
  }
}
async function previewCoinShower(signal: AbortSignal): Promise<void> {
  const eligible = () => !signal.aborted && rendererVisible();
  if (!eligible() || !await canPresentShower() || !eligible()) return;
  try {
    const shower = await prepareShower(signal, eligible);
    if (!shower || !eligible()) return;
    const duration = await launchShower({ durationMs: 3200, amounts: [{ currency: 'USD', minorAmount: '999', decimals: 2 }],
      count: 1, unavailableAmountCount: 0 }, shower, signal);
    if (duration) await waitForPlayback(duration, signal);
  } finally {
    await finishShower(signal);
  }
}
function render(message: PetMessage): void {
  if (message.generation < generation) return;
  if (message.generation !== generation) {
    if (generation !== -1) void invoke('stop_coin_shower').catch(() => {});
    generation = message.generation; cancelPresentation();
  }
  if (message.type === 'celebrate') { celebrations.payment(message); return; }
  currentState = message;
  connection();
}
function operation(message: PetOperation): void {
  if (message.operation !== 'environment') return;
  verifyingEnvironment = message.status === 'pending';
  if (!verifyingEnvironment) toast(() => operationNote(message, language));
  connection();
}
function resizePet(): void {
  void invoke('resize_pet', { detailsOpen: !element('details').hidden })
    .catch(() => toast(() => t().resizeFailed));
}
function details(open: boolean): void {
  element('details').hidden = !open;
  resizePet();
}
async function exportSkin(): Promise<void> {
  try {
    const path = await invoke<string | null>('choose_export'); if (!path) return;
    await invoke('export_skin', { path }); toast(() => t().exported);
  } catch { toast(() => t().exportFailed); }
}
element('drag-region').addEventListener('pointerdown', event => { if (event.button === 0) void getCurrentWindow().startDragging(); });
document.addEventListener('contextmenu', event => { event.preventDefault(); void invoke('open_menu', { x: event.clientX, y: event.clientY }).catch(() => toast(() => t().menuFailed)); });
document.addEventListener('keydown', event => {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  const bounds = element('drag-region').getBoundingClientRect();
  void invoke('open_menu', { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height * 0.72 })
    .catch(() => toast(() => t().menuFailed));
});
element('close-details').addEventListener('click', () => details(false));
element('reconnect').addEventListener('click', () => { void invoke('reconnect').catch(() => toast(() => t().reconnectFailed)); });
element('export').addEventListener('click', () => { void exportSkin(); });
await listen<PetMessage>('pet-message', event => render(event.payload));
await listen<PetOperation>('pet-operation', event => operation(event.payload));
await listen<boolean>('pet-presentation-setting', event => { if (!event.payload) cancelPresentation(); }, { target: 'main' });
await listen<boolean>('amount-setting', event => { showAmount = event.payload; if (!showAmount) clearAmounts(); });
await listen<string>('language-setting', event => { language = event.payload === 'en' ? 'en' : 'zh'; applyLanguage(); });
await listen<number>('pet-size-setting', event => {
  const scale = event.payload / 100;
  element('app').style.setProperty('--pet-scale', String(scale));
  view.setScale(scale);
  hitRegions.refresh();
}, { target: 'main' });
await listen<string>('pet-error', () => toast(() => t().actionFailed));
await listen<string>('pet-action', event => {
  if (event.payload === 'details') details(true);
  else if (event.payload === 'export') void exportSkin();
  else if (event.payload === 'preview-celebration') celebrations.preview();
});
const initial = await invoke<{ directory: string; state: PetState | null; operation: PetOperation | null; showAmount: boolean; language: Language }>('snapshot');
element('directory').textContent = initial.directory; showAmount = initial.showAmount; language = initial.language === 'en' ? 'en' : 'zh';
if (initial.state) render(initial.state);
if (initial.operation?.status === 'pending') operation(initial.operation);
applyLanguage();
resizePet();
document.addEventListener('visibilitychange', () => {
  if (!rendererVisible()) cancelPresentation();
  reportPresentation();
});
window.addEventListener('focus', reportPresentation);
reportPresentation();
setInterval(reportPresentation, 1000);
