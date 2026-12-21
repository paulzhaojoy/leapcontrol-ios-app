import type { Frame } from '../ha/measurements.ts';

type Batch = { cursor: number; frames: Frame[] };
export interface FrameJournal {
  stage(frames: Frame[]): Promise<void>;
  batch(): Promise<Batch>;
  ack(cursor: number): Promise<void>;
}

// One writer per account/vehicle. Failed staging, importing and acknowledging can each be retried.
export class FrameQueue {
  private pending: Frame[] = [];
  private last?: Frame;
  private running?: Promise<void>;
  private again = false;
  private journal?: FrameJournal;
  private commit: (frames: Frame[]) => Promise<void>;

  constructor(commit: (frames: Frame[]) => Promise<void>, journal?: FrameJournal) {
    this.commit = commit;
    this.journal = journal;
  }
  offer(frame: Frame) {
    if (this.last?.at === frame.at && this.last.tripBoundary === frame.tripBoundary && this.last.chargeOnly === frame.chargeOnly) return false;
    this.pending.push(frame);
    this.last = frame;
    return true;
  }
  flush(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.running = this.drain().finally(() => { this.running = undefined; });
    return this.running;
  }
  private async drain() {
    do {
      this.again = false;
      const frames = this.pending.slice();
      if (frames.length) {
        if (this.journal) await this.journal.stage(frames);
        else await this.commit(frames);
        this.pending.splice(0, frames.length);
      }
      if (this.journal) {
        for (;;) {
          const batch = await this.journal.batch();
          if (!batch.cursor) break;
          if (batch.frames.length) await this.commit(batch.frames);
          await this.journal.ack(batch.cursor);
          if (this.pending.length) break;
        }
      }
    } while (this.pending.length || this.again);
  }
  async reset() {
    await this.running?.catch(() => {});
    this.pending = [];
    this.last = undefined;
  }
}
