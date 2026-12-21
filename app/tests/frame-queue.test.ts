import assert from 'node:assert/strict';
import test from 'node:test';
import { FrameQueue, type FrameJournal } from '../src/data/cloud/frameQueue.ts';
import type { Frame } from '../src/data/ha/measurements.ts';

const sample = (at: number): Frame => ({ at, changed: ['odometer'], data: { odometer: at } });

test('failed writes retry the original sample and commit it before the next sample', async () => {
  const saved: number[] = [];
  let fail = true;
  const writer = new FrameQueue(async frames => {
    if (fail) throw new Error('full');
    saved.push(...frames.map(f => f.at));
  });
  writer.offer(sample(1));
  await assert.rejects(writer.flush());
  assert.deepEqual(saved, []);
  fail = false;
  assert.equal(writer.offer(sample(1)), false);
  writer.offer(sample(2)); await writer.flush();
  assert.deepEqual(saved, [1, 2]);
});

test('native staging, interrupted imports and interrupted ACKs survive reopening the queue', async () => {
  const durable = new Map<number, Frame>();
  const history = new Map<number, Frame>();
  let failure = 'stage';
  const journal: FrameJournal = {
    async stage(frames) { if (failure === 'stage') throw Error(); for (const f of frames) durable.set(f.at, f); },
    async batch() { return { frames: [...durable.values()], cursor: Math.max(0, ...durable.keys()) }; },
    async ack(cursor) { if (failure === 'ack') throw Error(); for (const key of durable.keys()) if (key <= cursor) durable.delete(key); },
  };
  const open = () => new FrameQueue(async frames => {
    if (failure === 'commit') throw Error();
    for (const f of frames) history.set(f.at, f);
  }, journal);
  const first = open();
  first.offer(sample(1)); await assert.rejects(first.flush());
  failure = 'commit'; first.offer(sample(2)); await assert.rejects(first.flush());
  assert.deepEqual([...durable.keys()], [1, 2]); assert.equal(history.size, 0);
  failure = 'ack'; await assert.rejects(open().flush());
  assert.deepEqual([...history.keys()], [1, 2]); assert.equal(durable.size, 2);
  failure = ''; await open().flush();
  assert.equal(durable.size, 0); assert.deepEqual([...history.keys()], [1, 2]);
});
