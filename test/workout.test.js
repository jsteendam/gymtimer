'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PREPARE_SECONDS, actualRestSeconds, repRestTarget, buildSetItems, groupExercises, buildPlaylist, resolveRestGate,
} = require('../workout.js');

function exercise(id, overrides) {
  return {
    id, name: id, sets: 3, variant: 'both', measure: 'reps', workSeconds: 30, reps: 10, restSeconds: 120,
    ...overrides,
  };
}

// Walks a playlist the way the player does: rest gates resolve when they start, and an
// item's anchorFor is recorded when it ends. repSeconds: exercise id → time to do a reps step.
function simulate(routine, repSeconds = {}) {
  const ids = Object.fromEntries(routine.exercises.map(ex => [ex.name, ex.id]));
  const anchors = {};
  const events = [];
  let now = 0;
  for (const item of buildPlaylist(routine)) {
    const id = ids[item.exerciseName];
    if (item.gateFor) {
      const seconds = resolveRestGate(item, anchors, now * 1000);
      events.push({ type: 'rest', seconds, t: now });
      now += seconds;
      continue;
    }
    if (item.stepIndex === 1) events.push({ type: 'start', id, set: item.setIndex, t: now });
    now += item.measure === 'time' ? item.seconds : repSeconds[id];
    if (item.stepIndex === item.stepsInSet) events.push({ type: 'end', id, set: item.setIndex, t: now });
    if (item.anchorFor) anchors[item.anchorFor] = now * 1000;
  }
  return events;
}

function time(events, type, id, set) {
  return events.find(e => e.type === type && e.id === id && e.set === set).t;
}

test('groupExercises splits on supersetWithNext', () => {
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(id => exercise(id));
  a.supersetWithNext = true;
  c.supersetWithNext = true; // last exercise's link is ignored
  d.supersetWithNext = true;
  assert.deepEqual(groupExercises([a, b, c, d]).map(g => g.map(ex => ex.id)), [['A', 'B'], ['C', 'D']]);
});

test('timed left/right set has a get-ready before each side', () => {
  const items = buildSetItems(exercise('A', { variant: 'leftRight', measure: 'time', workSeconds: 30 }));
  assert.deepEqual(items.map(i => [i.type, i.label, i.seconds]), [
    ['prepare', 'Get ready', PREPARE_SECONDS], ['work', 'Left', 30],
    ['prepare', 'Get ready', PREPARE_SECONDS], ['work', 'Right', 30],
  ]);
});

test('resolveRestGate counts an anchor at timestamp 0 and waits the full target without one', () => {
  const gate = { gateFor: [{ id: 'A', targetSeconds: 120 }] };
  assert.equal(resolveRestGate(gate, { A: 0 }, 50_000), 70);
  assert.equal(resolveRestGate(gate, {}, 50_000), 120);
  assert.equal(resolveRestGate(gate, { A: 0 }, 200_000), 0);
});

test('single reps exercise rests the full target between sets', () => {
  const events = simulate({ exercises: [exercise('A', { sets: 3, restSeconds: 90 })] }, { A: 40 });
  assert.deepEqual(events.filter(e => e.type === 'rest').map(e => e.seconds), [90, 90]);
});

test('single timed left/right exercise spaces same-side reps by the target', () => {
  const ex = exercise('A', { sets: 2, variant: 'leftRight', measure: 'time', workSeconds: 30, restSeconds: 120 });
  const events = simulate({ exercises: [ex] });
  assert.deepEqual(events.filter(e => e.type === 'rest').map(e => e.seconds), [actualRestSeconds(ex)]);
  assert.equal(time(events, 'start', 'A', 2) - time(events, 'start', 'A', 1), PREPARE_SECONDS + 30 + 120);
});

// The workout from the bug report: rest in a superset runs from the end of each
// exercise's own previous set (A0, B0, C0, A1 once 2m past A0's end, B1 once 2m past B0's end, …).
test('superset rests each exercise from the end of its previous set', () => {
  const a = exercise('A', { sets: 4, variant: 'leftRight', measure: 'time', workSeconds: 30, restSeconds: 120, supersetWithNext: true });
  const b = exercise('B', { sets: 3, reps: 20, restSeconds: 120, supersetWithNext: true });
  const c = exercise('C', { sets: 3, reps: 12, restSeconds: 120 });
  const events = simulate({ exercises: [a, b, c] }, { B: 40, C: 30 });

  const order = events.filter(e => e.type === 'start').map(e => `${e.id}${e.set}`);
  assert.deepEqual(order, ['A1', 'B1', 'C1', 'A2', 'B2', 'C2', 'A3', 'B3', 'C3', 'A4']);

  for (const ex of [a, b, c]) {
    for (let set = 2; set <= ex.sets; set++) {
      const gap = time(events, 'start', ex.id, set) - time(events, 'end', ex.id, set - 1);
      assert.ok(gap >= 120, `${ex.id}${set} started ${gap}s after ${ex.id}${set - 1} ended`);
    }
  }
  // A is the bottleneck, so it gets exactly its target, including the lone 4th set.
  for (let set = 2; set <= 4; set++) {
    assert.equal(time(events, 'start', 'A', set) - time(events, 'end', 'A', set - 1), 120);
  }
});

test('next exercise waits until every superset member has rested', () => {
  const a = exercise('A', { sets: 1, restSeconds: 60, supersetWithNext: true });
  const b = exercise('B', { sets: 1, restSeconds: 90 });
  const c = exercise('C', { sets: 1 });
  const events = simulate({ exercises: [a, b, c] }, { A: 30, B: 30, C: 30 });
  assert.equal(time(events, 'start', 'C', 1) - time(events, 'end', 'B', 1), 90);
});

// 10s holds with 50s rest between reps (get-ready included) and 3 minutes between sets.
test('timed reps per set rest the rep rest between holds and the set rest between sets', () => {
  const ex = exercise('A', { sets: 2, measure: 'time', workSeconds: 10, holds: 3, repRestSeconds: 50, restSeconds: 180 });
  const events = simulate({ exercises: [ex] });
  const rep = 50 - PREPARE_SECONDS;
  assert.deepEqual(events.filter(e => e.type === 'rest').map(e => e.seconds), [rep, rep, 180, rep, rep]);
  // One hold starts every minute within a set.
  assert.equal(events.at(-1).t - time(events, 'start', 'A', 2), 2 * 60 + PREPARE_SECONDS + 10);
  assert.equal(time(events, 'start', 'A', 2) - time(events, 'end', 'A', 1), 180);
});

test('timed left/right reps space same-side holds by the rep rest', () => {
  const ex = exercise('A', { sets: 1, variant: 'leftRight', measure: 'time', workSeconds: 10, holds: 2, repRestSeconds: 60 });
  const items = buildSetItems(ex);
  assert.deepEqual(items.map(i => [i.type, i.label, i.repIndex]), [
    ['prepare', 'Get ready', 1], ['work', 'Left', 1], ['prepare', 'Get ready', 1], ['work', 'Right', 1],
    ['rest', 'Rest', 2],
    ['prepare', 'Get ready', 2], ['work', 'Left', 2], ['prepare', 'Get ready', 2], ['work', 'Right', 2],
  ]);
  const events = simulate({ exercises: [ex] });
  assert.deepEqual(events.filter(e => e.type === 'rest').map(e => e.seconds), [actualRestSeconds(ex, repRestTarget(ex))]);
  // Left holds start 60s after the previous Left hold ended.
  assert.equal(actualRestSeconds(ex, repRestTarget(ex)) + 2 * PREPARE_SECONDS + 10, 60);
});

test('rep rest in a superset runs from the end of the previous rep', () => {
  const a = exercise('A', { sets: 1, variant: 'leftRight', measure: 'time', workSeconds: 10, holds: 2, repRestSeconds: 60, supersetWithNext: true });
  const b = exercise('B', { sets: 1 });
  const events = simulate({ exercises: [a, b] }, { B: 30 });
  assert.deepEqual(events.filter(e => e.type === 'rest').map(e => e.seconds), [60 - PREPARE_SECONDS]);
});

test('holds only apply to timed exercises', () => {
  assert.equal(buildSetItems(exercise('A', { measure: 'reps', holds: 4 })).length, 1);
  assert.equal(buildSetItems(exercise('A', { measure: 'time' })).length, 2);
});
