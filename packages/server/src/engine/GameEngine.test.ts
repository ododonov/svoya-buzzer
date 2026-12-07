import { ARM_DELAY_MS } from '@svoya/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { GameEngine } from './GameEngine';
import type { EngineEvent, Result } from './types';
import { VirtualTime } from './VirtualTime';

function must<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.value;
}

let vt: VirtualTime;
let engine: GameEngine;
let events: EngineEvent[];
let ids: { a: string; b: string; c: string };

/** Игра с тремя игроками в состоянии «Между вопросами». */
beforeEach(() => {
  vt = new VirtualTime(1000);
  engine = new GameEngine(vt, vt);
  events = [];
  engine.on((e) => events.push(e));
  must(engine.createGame('Тест'));
  ids = {
    a: must(engine.join('Аня')).playerId,
    b: must(engine.join('Борис')).playerId,
    c: must(engine.join('Вика')).playerId,
  };
  for (const id of Object.values(ids)) engine.reportRtt(id, 20);
  must(engine.startGame());
});

/** Открыть вопрос выбором номинала и дождаться момента открытия кнопок. */
function openQuestion(value = 200): string {
  const { questionId } = must(engine.setValue(value));
  vt.advance(ARM_DELAY_MS);
  return questionId;
}

/** Нажатие с честной меткой: нажали `ago` мс назад по серверному времени. */
function press(playerId: string, questionId: string, ago = 10) {
  return engine.buzz(playerId, questionId, vt.now() - ago);
}

const host = () => engine.hostView();

describe('лобби и игроки', () => {
  it('не начинает игру с одним игроком', () => {
    const e = new GameEngine(vt, vt);
    must(e.createGame('Соло'));
    must(e.join('Один'));
    expect(e.startGame()).toMatchObject({ ok: false, code: 'invalid_phase' });
  });

  it('не пускает пятого игрока и повтор имени без учёта регистра', () => {
    expect(engine.join('аня')).toMatchObject({ ok: false, code: 'name_taken' });
    must(engine.join('Гена'));
    expect(engine.join('Дима')).toMatchObject({ ok: false, code: 'game_full' });
  });

  it('переподключение по токену сохраняет игрока', () => {
    const e = new GameEngine(vt, vt);
    must(e.createGame('Т'));
    const first = must(e.join('Олег'));
    e.disconnect(first.playerId);
    expect(e.hostView().players[0]?.connected).toBe(false);
    const again = must(e.join('другое имя', first.token));
    expect(again).toEqual({ playerId: first.playerId, token: first.token, reconnected: true });
    expect(e.hostView().players[0]).toMatchObject({ name: 'Олег', connected: true });
  });

  it('без токена игрок не на связи возвращается по имени со счётом', () => {
    const q = openQuestion(300);
    press(ids.b, q);
    vt.advance(200);
    must(engine.judge('correct'));
    engine.disconnect(ids.b);
    const back = must(engine.join('борис')); // другой телефон, другой регистр
    expect(back).toMatchObject({ playerId: ids.b, reconnected: true });
    expect(host().players.find((p) => p.id === ids.b)).toMatchObject({ score: 300, connected: true, name: 'Борис' });
  });

  it('автоматический повторный вход не создаёт нового игрока', () => {
    expect(engine.join('Гость', undefined, true)).toMatchObject({ ok: false, code: 'new_game' });
    expect(host().players).toHaveLength(3);
    engine.disconnect(ids.a);
    expect(must(engine.join('аня', undefined, true))).toMatchObject({ playerId: ids.a, reconnected: true });
  });

  it('после смены имени игрок остаётся тем же и возвращается по новому имени', () => {
    must(engine.adjustScore(ids.b, 100));
    must(engine.renamePlayer(ids.b, 'Боря'));
    engine.disconnect(ids.b);
    expect(must(engine.join('Боря', undefined, true))).toMatchObject({ playerId: ids.b, reconnected: true });
    expect(host().players.find((p) => p.id === ids.b)).toMatchObject({ name: 'Боря', score: 100 });
    expect(host().players).toHaveLength(3);
  });

  it('отменить можно только игру в лобби', () => {
    expect(engine.cancelGame()).toMatchObject({ ok: false, code: 'invalid_phase' });
    const e = new GameEngine(vt, vt);
    const seen: EngineEvent[] = [];
    e.on((ev) => seen.push(ev));
    const { gameId } = must(e.createGame('Лишняя'));
    must(e.join('Аня'));
    must(e.cancelGame());
    expect(seen).toContainEqual({ type: 'cancelled', gameId });
    expect(e.hostView()).toMatchObject({ gameId: null, players: [] });
    expect(e.snapshot()).toBeNull();
    must(e.createGame('Нужная'));
  });

  it('после завершения игры имя не меняется', () => {
    must(engine.finishGame());
    expect(engine.renamePlayer(ids.a, 'Новое')).toMatchObject({ ok: false, code: 'invalid_phase' });
  });

  it('занять имя игрока, который на связи, нельзя', () => {
    expect(engine.join('Борис')).toMatchObject({ ok: false, code: 'name_taken' });
  });

  it('заметное изменение пинга сразу уходит пульту, мелкое — нет', () => {
    const v0 = host().version;
    engine.reportRtt(ids.a, 21); // было 20 — шум
    expect(host().version).toBe(v0);
    engine.reportRtt(ids.a, 80);
    expect(host().version).toBe(v0 + 1);
    expect(host().players.find((p) => p.id === ids.a)?.rttMs).toBe(80);
  });

  it('удаляет игрока только между вопросами', () => {
    openQuestion();
    expect(engine.kickPlayer(ids.c)).toMatchObject({ ok: false, code: 'invalid_phase' });
    must(engine.closeQuestionCmd());
    must(engine.kickPlayer(ids.c));
    expect(host().players.map((p) => p.id)).toEqual([ids.a, ids.b]);
    expect(events).toContainEqual({ type: 'kicked', playerId: ids.c });
  });
});

describe('вопрос', () => {
  it('выбор номинала сразу открывает кнопки без отсчёта, T_open = сейчас + 150 мс', () => {
    const now = vt.now();
    const { questionId } = must(engine.setValue(100));
    expect(host().phase).toBe('armed');
    expect(host().question).toMatchObject({ countdownStarted: false, buzzDeadline: null, value: 100 });
    expect(events).toContainEqual({
      type: 'arm',
      playerIds: [ids.a, ids.b, ids.c],
      questionId,
      tOpen: now + 150,
      deadline: null,
    });
  });

  it('пока ведущий читает, кнопки открыты сколько угодно', () => {
    const q = openQuestion();
    vt.advance(60_000);
    expect(host().phase).toBe('armed');
    press(ids.b, q);
    vt.advance(200);
    expect(host().question?.answeringPlayerId).toBe(ids.b);
  });

  it('«Начать отсчёт» запускает таймер на нажатие; без нажатий вопрос закрывается', () => {
    openQuestion();
    vt.advance(5_000); // читаем вопрос
    must(engine.startCountdown());
    expect(host().question).toMatchObject({ countdownStarted: true, buzzDeadline: vt.now() + 7000 });
    expect(engine.startCountdown()).toMatchObject({ ok: false, code: 'invalid_phase' });
    vt.advance(6999);
    expect(host().phase).toBe('armed');
    vt.advance(1);
    expect(host().phase).toBe('idle');
  });

  it('отсчёт нельзя запустить, когда кто-то уже отвечает', () => {
    const q = openQuestion();
    press(ids.a, q);
    vt.advance(200);
    expect(engine.startCountdown()).toMatchObject({ ok: false, code: 'invalid_phase' });
  });

  it('после «Неверно» до конца чтения отсчёта нет, после — отсчёт идёт сразу', () => {
    let q = openQuestion();
    press(ids.a, q); // перебил ведущего на середине вопроса
    vt.advance(200);
    must(engine.judge('wrong'));
    expect(host().question).toMatchObject({ countdownStarted: false, buzzDeadline: null });
    must(engine.startCountdown());
    q = host().question!.questionId;
    vt.advance(ARM_DELAY_MS);
    press(ids.b, q);
    vt.advance(200);
    must(engine.judge('wrong'));
    const h = host().question!;
    expect(h.countdownStarted).toBe(true);
    expect(h.buzzDeadline).toBe(h.tOpen + 7000);
  });

  it('номинал можно исправить во время вопроса', () => {
    const q = openQuestion(200);
    must(engine.setValue(400));
    expect(host().question?.value).toBe(400);
    expect(host().question?.questionId).toBe(q);
    press(ids.a, q);
    vt.advance(200);
    must(engine.judge('correct'));
    expect(engine.scoreOf(ids.a)).toBe(400);
  });

  it('первое нажатие открывает окно сбора, затем выигрывает наименьшая метка', () => {
    const q = openQuestion();
    vt.advance(300);
    press(ids.b, q, 5); // пришло первым, но нажато позже
    expect(host().phase).toBe('collecting');
    vt.advance(40);
    press(ids.a, q, 60); // пришло позже, нажато раньше
    vt.advance(120);
    const h = host();
    expect(h.phase).toBe('answering');
    expect(h.question?.answeringPlayerId).toBe(ids.a);
    expect(h.buzzLog.map((l) => l.playerId)).toEqual([ids.a, ids.b]);
    expect(h.buzzLog[1]?.lagMs).toBe(15);
    expect(h.buzzLog.every((l) => !l.adjusted)).toBe(true);
    expect(events).toContainEqual({ type: 'buzzResult', playerId: ids.a, questionId: q, outcome: 'won' });
    expect(events).toContainEqual({ type: 'buzzResult', playerId: ids.b, questionId: q, outcome: 'late' });
  });

  it('если нажали все, окно сбора закрывается сразу', () => {
    const q = openQuestion();
    vt.advance(100);
    press(ids.a, q, 3);
    press(ids.b, q, 10);
    press(ids.c, q, 20);
    expect(host().phase).toBe('answering');
    expect(host().question?.answeringPlayerId).toBe(ids.c);
  });

  it('при равенстве меток до 1 мс побеждает пришедший раньше', () => {
    const q = openQuestion();
    vt.advance(100);
    const t = vt.now() - 10;
    engine.buzz(ids.b, q, t + 0.8);
    vt.advance(5);
    engine.buzz(ids.a, q, t);
    vt.advance(200);
    expect(host().question?.answeringPlayerId).toBe(ids.b);
  });

  it('нажатие после окна сбора попадает в протокол как опоздавшее', () => {
    const q = openQuestion();
    press(ids.a, q);
    vt.advance(200);
    press(ids.c, q);
    expect(host().buzzLog.map((l) => l.playerId)).toEqual([ids.a, ids.c]);
    expect(events).toContainEqual({ type: 'buzzResult', playerId: ids.c, questionId: q, outcome: 'late' });
    expect(host().question?.answeringPlayerId).toBe(ids.a);
  });

  it('отклоняет нажатие по закрытому вопросу и повторное нажатие', () => {
    const q = openQuestion();
    press(ids.a, q);
    expect(press(ids.a, q)).toEqual({ ok: true, value: { accepted: false } });
    vt.advance(200);
    must(engine.judge('void'));
    expect(press(ids.b, q)).toMatchObject({ ok: false, code: 'invalid_phase' });
  });

  it('«Верно» начисляет номинал и закрывает вопрос', () => {
    const q = openQuestion(300);
    press(ids.a, q);
    vt.advance(200);
    must(engine.judge('correct'));
    const h = host();
    expect(h.phase).toBe('idle');
    expect(h.value).toBeNull();
    expect(h.players.find((p) => p.id === ids.a)?.score).toBe(300);
  });

  it('«Неверно» снимает номинал и открывает кнопки остальным с новым questionId', () => {
    const q1 = openQuestion(400);
    press(ids.a, q1);
    vt.advance(200);
    events.length = 0;
    must(engine.judge('wrong'));
    const h = host();
    expect(h.phase).toBe('armed');
    expect(h.players.find((p) => p.id === ids.a)).toMatchObject({ score: -400, answered: true });
    const arm = events.find((e) => e.type === 'arm');
    expect(arm).toMatchObject({ playerIds: [ids.b, ids.c] });
    const q2 = h.question!.questionId;
    expect(q2).not.toBe(q1);
    vt.advance(ARM_DELAY_MS);
    expect(press(ids.a, q2)).toMatchObject({ ok: false, code: 'invalid_phase' });
    press(ids.b, q2);
    vt.advance(200);
    must(engine.judge('correct'));
    expect(host().players.find((p) => p.id === ids.b)?.score).toBe(400);
  });

  it('половинчатые минусы снимают половину номинала с округлением вниз', () => {
    must(engine.updateSettings({ penaltyMode: 'half' }));
    const q = openQuestion(250);
    press(ids.a, q);
    vt.advance(200);
    must(engine.judge('wrong'));
    expect(engine.scoreOf(ids.a)).toBe(-125);
    expect(engine.events.at(-1)).toMatchObject({ reason: 'wrong', delta: -125, value: 250 });
  });

  it('без минусов неверный ответ не меняет счёт, но кнопки открываются остальным', () => {
    must(engine.updateSettings({ penaltyMode: 'none' }));
    const q = openQuestion(500);
    press(ids.a, q);
    vt.advance(200);
    must(engine.judge('wrong'));
    expect(engine.scoreOf(ids.a)).toBe(0);
    expect(engine.events).toHaveLength(0);
    expect(host()).toMatchObject({ phase: 'armed' });
    expect(host().players.find((p) => p.id === ids.a)?.answered).toBe(true);
  });

  it('настройки меняются только между вопросами', () => {
    openQuestion();
    expect(engine.updateSettings({ valueStep: 10 })).toMatchObject({ ok: false, code: 'invalid_phase' });
    must(engine.closeQuestionCmd());
    must(engine.updateSettings({ valueStep: 10 }));
    expect(host().settings.valueStep).toBe(10);
  });

  it('если ошиблись все, вопрос закрывается', () => {
    let q = openQuestion(100);
    for (const id of [ids.a, ids.b, ids.c]) {
      press(id, q);
      vt.advance(200);
      must(engine.judge('wrong'));
      if (host().phase === 'armed') {
        q = host().question!.questionId;
        vt.advance(ARM_DELAY_MS);
      }
    }
    expect(host().phase).toBe('idle');
    expect(host().players.map((p) => p.score)).toEqual([-100, -100, -100]);
  });

  it('«Без очков» закрывает вопрос без изменения счёта', () => {
    const q = openQuestion();
    press(ids.a, q);
    vt.advance(200);
    must(engine.judge('void'));
    expect(host().phase).toBe('idle');
    expect(host().players.every((p) => p.score === 0)).toBe(true);
  });

  it('таймер на ответ только сигнализирует', () => {
    const q = openQuestion();
    press(ids.a, q);
    vt.advance(120);
    expect(host().question?.answerTimedOut).toBe(false);
    vt.advance(6_999);
    expect(host().question?.answerTimedOut).toBe(false);
    vt.advance(1); // по умолчанию 7 с на ответ
    expect(host().phase).toBe('answering');
    expect(host().question?.answerTimedOut).toBe(true);
  });

  it('выключенные таймеры не закрывают вопрос', () => {
    must(engine.updateSettings({ buzzTimeoutMs: 0, answerTimeoutMs: 0 }));
    const q = openQuestion();
    must(engine.startCountdown());
    expect(host().question?.buzzDeadline).toBeNull();
    vt.advance(60_000);
    expect(host().phase).toBe('armed');
    press(ids.a, q);
    vt.advance(60_000);
    expect(host().question).toMatchObject({ answerDeadline: null, answerTimedOut: false });
  });

  it('отключившийся игрок не мешает закрыть окно сбора досрочно', () => {
    const q = openQuestion();
    engine.disconnect(ids.c);
    press(ids.a, q, 3);
    press(ids.b, q, 4);
    expect(host().phase).toBe('answering');
  });
});

describe('проверка правдоподобия', () => {
  it('подменённая метка заменяется и выигрывает не больше пинга', () => {
    const q = openQuestion();
    vt.advance(500);
    // Подмена: метка на 400 мс раньше прихода при пинге 20 мс → станет «приход − 10».
    engine.buzz(ids.a, q, vt.now() - 400);
    vt.advance(5);
    // Честный игрок нажал на 15 мс раньше подменщика.
    press(ids.b, q, 20);
    vt.advance(200);
    const h = host();
    expect(h.question?.answeringPlayerId).toBe(ids.b);
    const a = h.buzzLog.find((l) => l.playerId === ids.a);
    expect(a?.adjusted).toBe(true);
  });
});

describe('счёт', () => {
  it('ручная правка и отмена компенсирующим событием', () => {
    must(engine.adjustScore(ids.b, 500, 'кот в мешке'));
    must(engine.adjustScore(ids.b, -100));
    expect(host().players.find((p) => p.id === ids.b)?.score).toBe(400);
    must(engine.undo());
    expect(host().players.find((p) => p.id === ids.b)?.score).toBe(500);
    must(engine.undo());
    expect(host().players.find((p) => p.id === ids.b)?.score).toBe(0);
    expect(host().canUndo).toBe(false);
    expect(engine.undo()).toMatchObject({ ok: false });
    expect(engine.events.map((e) => e.reason)).toEqual(['manual', 'manual', 'undo', 'undo']);
  });

  it('отменяет 20 последних действий', () => {
    for (let i = 1; i <= 25; i++) must(engine.adjustScore(ids.a, i));
    for (let i = 0; i < 20; i++) must(engine.undo());
    expect(engine.scoreOf(ids.a)).toBe(1 + 2 + 3 + 4 + 5);
  });

  it('правка и отмена недоступны во время вопроса', () => {
    openQuestion();
    expect(engine.adjustScore(ids.a, 100)).toMatchObject({ ok: false, code: 'invalid_phase' });
    expect(engine.undo()).toMatchObject({ ok: false, code: 'invalid_phase' });
  });

  it('итоги делят места при равенстве очков', () => {
    must(engine.adjustScore(ids.a, 300));
    must(engine.adjustScore(ids.b, 300));
    must(engine.adjustScore(ids.c, -100));
    const results = must(engine.finishGame());
    expect(results.map((r) => [r.name, r.place])).toEqual([
      ['Аня', 1],
      ['Борис', 1],
      ['Вика', 3],
    ]);
    expect(host().phase).toBe('finished');
  });
});

describe('итоги по вопросу и табло', () => {
  it('«плюсанулся» и «минусанулся» видны до следующего вопроса', () => {
    let q = openQuestion(300);
    press(ids.a, q);
    vt.advance(200);
    must(engine.judge('wrong'));
    q = host().question!.questionId;
    vt.advance(ARM_DELAY_MS);
    press(ids.b, q);
    vt.advance(200);
    must(engine.judge('correct'));
    const outcomes = Object.fromEntries(host().players.map((p) => [p.name, p.outcome]));
    expect(outcomes).toEqual({
      Аня: { result: 'wrong', delta: -300 },
      Борис: { result: 'correct', delta: 300 },
      Вика: null,
    });
    // Вопрос закрыт, итоги ещё на экране; новый вопрос их сбрасывает.
    expect(host().phase).toBe('idle');
    openQuestion(100);
    expect(host().players.every((p) => p.outcome === null)).toBe(true);
  });

  it('отмена убирает итог игрока', () => {
    const q = openQuestion(200);
    press(ids.c, q);
    vt.advance(200);
    must(engine.judge('correct'));
    must(engine.undo());
    expect(host().players.find((p) => p.id === ids.c)?.outcome).toBeNull();
  });

  it('без минусов неверный ответ показывается как промах с нулём', () => {
    must(engine.updateSettings({ penaltyMode: 'none' }));
    const q = openQuestion(200);
    press(ids.a, q);
    vt.advance(200);
    must(engine.judge('wrong'));
    expect(host().players.find((p) => p.id === ids.a)?.outcome).toEqual({ result: 'wrong', delta: 0 });
  });

  it('снимок табло без пингов и служебных полей', () => {
    const q = openQuestion(400);
    press(ids.b, q);
    vt.advance(200);
    const b = engine.boardView('http://192.168.0.10:8080/play');
    expect(b).toMatchObject({
      role: 'board',
      phase: 'answering',
      joinUrl: 'http://192.168.0.10:8080/play',
      question: { value: 400, answeringPlayerId: ids.b },
      buzzLog: [{ playerId: ids.b, lagMs: 0 }],
    });
    expect(b.players[0]).not.toHaveProperty('rttMs');
    expect(b.question).not.toHaveProperty('questionId');
    expect(b).not.toHaveProperty('settings');
  });
});

describe('восстановление после перезапуска', () => {
  it('снимок переносит игроков, счёт, настройки и историю отмены', () => {
    must(engine.updateSettings({ valueStep: 200, penaltyMode: 'half' }));
    must(engine.adjustScore(ids.a, 300));
    must(engine.adjustScore(ids.b, -100));
    const snap = JSON.parse(JSON.stringify(engine.snapshot()));

    const vt2 = new VirtualTime(5);
    const restored = new GameEngine(vt2, vt2);
    restored.restore(snap);
    const h = restored.hostView();
    expect(h).toMatchObject({ phase: 'idle', recovered: true, settings: { valueStep: 200, penaltyMode: 'half' } });
    expect(h.version).toBeGreaterThan(host().version);
    expect(h.players.map((p) => [p.name, p.score, p.connected])).toEqual([
      ['Аня', 300, false],
      ['Борис', -100, false],
      ['Вика', 0, false],
    ]);
    // Отмена работает по восстановленному журналу.
    must(restored.undo());
    expect(restored.scoreOf(ids.b)).toBe(0);
  });

  it('снимок версии 0.2 без стартового номинала: кнопки начинаются с шага, как раньше', () => {
    must(engine.updateSettings({ valueStep: 200 }));
    const snap = JSON.parse(JSON.stringify(engine.snapshot()));
    delete snap.game.settings.valueStart;
    const restored = new GameEngine(vt, vt);
    restored.restore(snap);
    expect(restored.hostView().settings).toMatchObject({ valueStart: 200, valueStep: 200 });
  });

  it('вопрос в полёте сбрасывается, телефоны входят по прежним токенам', () => {
    const token = (() => {
      const e = new GameEngine(vt, vt);
      must(e.createGame('Т'));
      const t = must(e.join('Олег')).token;
      must(e.join('Ира'));
      must(e.startGame());
      must(e.setValue(500));
      vt.advance(ARM_DELAY_MS);
      return { t, snap: JSON.parse(JSON.stringify(e.snapshot())) };
    })();
    expect(token.snap.game.phase).toBe('armed');

    const restored = new GameEngine(vt, vt);
    restored.restore(token.snap);
    expect(restored.hostView()).toMatchObject({ phase: 'idle', question: null, value: null });
    expect(must(restored.join('Олег', token.t))).toMatchObject({ playerId: 'p1', reconnected: true });
    // Следующий вопрос снимает отметку о восстановлении.
    must(restored.join('Ира'));
    must(restored.setValue(100));
    expect(restored.hostView().recovered).toBe(false);
  });

  it('завершение игры сообщает итоги', () => {
    must(engine.adjustScore(ids.c, 100));
    must(engine.finishGame());
    const fin = events.find((e) => e.type === 'finished');
    expect(fin).toMatchObject({ type: 'finished', results: [{ name: 'Вика', score: 100, place: 1 }, {}, {}] });
  });
});

describe('снимок игрока', () => {
  it('показывает своё состояние и кто отвечает', () => {
    const q = openQuestion(200);
    expect(engine.playerView(ids.b)).toMatchObject({ phase: 'armed', questionId: q, value: 200 });
    press(ids.a, q);
    vt.advance(200);
    expect(engine.playerView(ids.b)).toMatchObject({
      phase: 'answering',
      tOpen: null,
      answering: { id: ids.a, name: 'Аня' },
      me: { score: 0, answered: false },
    });
    expect(engine.playerView('nope')).toBeNull();
  });
});
