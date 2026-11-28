import type { Clock, Scheduler } from './types';

interface Task {
  at: number;
  seq: number;
  fn: () => void;
  cancelled: boolean;
}

/** Виртуальное время для тестов: часы и планировщик, которые двигаются только по advance(). */
export class VirtualTime implements Clock, Scheduler {
  private t = 0;
  private seq = 0;
  private tasks: Task[] = [];

  constructor(start = 0) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  set(fn: () => void, ms: number): Task {
    const task: Task = { at: this.t + Math.max(0, ms), seq: this.seq++, fn, cancelled: false };
    this.tasks.push(task);
    return task;
  }

  clear(handle: unknown): void {
    if (handle && typeof handle === 'object' && 'cancelled' in handle) (handle as Task).cancelled = true;
  }

  /** Выполнить всё, что запланировано на ближайшие ms миллисекунд, по порядку. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next: Task | null = null;
      for (const task of this.tasks) {
        if (task.cancelled || task.at > end) continue;
        if (!next || task.at < next.at || (task.at === next.at && task.seq < next.seq)) next = task;
      }
      if (!next) break;
      this.tasks = this.tasks.filter((x) => x !== next);
      this.t = next.at;
      next.fn();
    }
    this.tasks = this.tasks.filter((x) => !x.cancelled);
    this.t = end;
  }

  get pending(): number {
    return this.tasks.filter((x) => !x.cancelled).length;
  }
}
