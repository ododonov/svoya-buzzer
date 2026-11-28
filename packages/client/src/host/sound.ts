/**
 * Звуки пульта через Web Audio, без файлов (работает офлайн).
 * Браузер разрешает звук только после жеста пользователя: unlock() вызывается
 * по кнопке «Начать игру» и при первом нажатии клавиши или клике.
 */
let ctx: AudioContext | null = null;

export function unlockAudio(): void {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
  } catch {
    ctx = null;
  }
}

export function audioUnlocked(): boolean {
  return ctx?.state === 'running';
}

function tone(freq: number, startOffset: number, duration: number, volume = 0.25): void {
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, t0);
  gain.gain.linearRampToValueAtTime(volume, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
}

/** Кто-то нажал: короткий яркий сигнал. */
export function playBuzz(): void {
  tone(988, 0, 0.18);
  tone(1319, 0.09, 0.22);
}

/** Время вышло: два низких сигнала. */
export function playTimeout(): void {
  tone(330, 0, 0.25, 0.3);
  tone(262, 0.3, 0.35, 0.3);
}

/** Ведущий дочитал вопрос и запустил отсчёт: восходящий сигнал «время пошло». */
export function playCountdownStart(): void {
  tone(523, 0, 0.12);
  tone(659, 0.1, 0.12);
  tone(784, 0.2, 0.2);
}

/** Тик отсчёта каждую секунду; последние три секунды — выше и громче. */
export function playTick(urgent: boolean): void {
  if (urgent) tone(1047, 0, 0.12, 0.3);
  else tone(784, 0, 0.06, 0.15);
}

/** Верно / неверно — для отклика на действие ведущего. */
export function playCorrect(): void {
  tone(660, 0, 0.12);
  tone(880, 0.1, 0.18);
}

export function playWrong(): void {
  tone(220, 0, 0.3, 0.3);
}
