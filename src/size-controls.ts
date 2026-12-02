import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { messages, type Language } from './i18n.ts';
import './size-controls.css';

const slider = document.querySelector<HTMLInputElement>('#size-slider')!;
const close = document.querySelector<HTMLButtonElement>('#close-size')!;
const error = document.querySelector<HTMLParagraphElement>('#resize-error')!;
let language: Language = 'zh';
let frame = 0;
let request = 0;

function applyLanguage(selected: Language): void {
  language = selected;
  document.documentElement.lang = selected === 'zh' ? 'zh-CN' : 'en';
  slider.setAttribute('aria-label', messages[selected].petSize);
  close.setAttribute('aria-label', messages[selected].closeSize);
  close.title = messages[selected].closeSize;
  if (error.textContent) reportError(true);
}

function updateSlider(): void {
  slider.setAttribute('aria-valuetext', `${slider.value}%`);
  const progress = (slider.valueAsNumber - Number(slider.min)) / (Number(slider.max) - Number(slider.min));
  slider.style.setProperty('--size-progress', `${100 * progress}%`);
}

function reportError(failed: boolean): void {
  const message = failed ? messages[language].resizeFailed : '';
  error.textContent = message;
  slider.title = message;
  slider.setAttribute('aria-invalid', String(failed));
}

async function updateSize(save: boolean): Promise<void> {
  const current = ++request;
  try {
    await invoke('update_pet_size', { percent: slider.valueAsNumber, save });
    if (current === request) reportError(false);
  } catch {
    if (current === request) reportError(true);
  }
}

slider.addEventListener('input', () => {
  updateSlider();
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    void updateSize(false);
  });
});

function closeControls(): void {
  void getCurrentWindow().close().catch(() => reportError(true));
}
close.addEventListener('click', closeControls);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeControls();
});
slider.addEventListener('change', () => {
  cancelAnimationFrame(frame);
  frame = 0;
  void updateSize(true);
});

await listen<Language>('language-setting', event => applyLanguage(event.payload));
try {
  const saved = await invoke<{ percent: number; language: Language; min: number; max: number }>('size_controls_state');
  applyLanguage(saved.language);
  slider.min = String(saved.min);
  slider.max = String(saved.max);
  slider.value = String(saved.percent);
  updateSlider();
  slider.disabled = false;
} catch {
  reportError(true);
}
