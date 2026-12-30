'use strict';

/* =======================================================================
   Workout timing: step generation, playlist and rest gates.
   Pure functions shared by the editor, the player (app.js) and the tests.
   ======================================================================= */

const PREPARE_SECONDS = 5; // fixed countdown before every timed side

// Timed exercises can repeat their hold several times per set; reps exercises do one round.
function holdsPerSet(ex) {
  return ex.measure === 'time' ? Math.max(1, Number(ex.holds) || 1) : 1;
}

// Rep rest includes the get-ready before the next hold, so a 10s hold with 50s rep rest
// starts a hold every minute.
function repRestTarget(ex) {
  return Math.max(0, (Number(ex.repRestSeconds) || 0) - PREPARE_SECONDS);
}

// The pause the player actually shows for a rest target (between sets by default, or pass
// ex.repRestSeconds). For timed left/right the clock starts after Left, so Right's get-ready
// and hold count toward it.
function actualRestSeconds(ex, targetSeconds = ex.restSeconds) {
  const target = Math.max(0, Number(targetSeconds) || 0);
  if (ex.variant === 'leftRight' && ex.measure === 'time') {
    const workSeconds = Math.max(0, Number(ex.workSeconds) || 0);
    return Math.max(0, target - PREPARE_SECONDS - workSeconds);
  }
  return target;
}

// Items for one set: each rep's prepare/work steps, with a rep-rest gate between reps.
// The work item that starts the exercise's rest clock (Left for timed left/right, otherwise
// the last side; always the last side when anchorAtEnd) is flagged with anchorFor.
function buildSetItems(ex, anchorAtEnd = false) {
  const items = [];
  const sides = ex.variant === 'leftRight' ? ['Left', 'Right'] : [ex.name || 'Work'];
  const anchorIndex = !anchorAtEnd && ex.variant === 'leftRight' && ex.measure === 'time' ? 0 : sides.length - 1;
  const repsTotal = holdsPerSet(ex);

  for (let repIndex = 1; repIndex <= repsTotal; repIndex++) {
    const rep = { repIndex, repsTotal };
    if (repIndex > 1) {
      items.push({
        ...rep, type: 'rest', measure: 'time', label: 'Rest',
        gateFor: [{ id: ex.id, targetSeconds: repRestTarget(ex) }],
      });
    }
    sides.forEach((label, i) => {
      let work;
      if (ex.measure === 'time') {
        items.push({ ...rep, type: 'prepare', measure: 'time', label: 'Get ready', seconds: PREPARE_SECONDS });
        work = { ...rep, type: 'work', measure: 'time', label, seconds: Math.max(0, Number(ex.workSeconds) || 0) };
      } else {
        work = { ...rep, type: 'work', measure: 'reps', label, reps: Math.max(1, Number(ex.reps) || 1) };
      }
      if (i === anchorIndex) work.anchorFor = ex.id;
      items.push(work);
    });
  }

  return items;
}

// Rest before the next set/round: waits until every listed exercise has reached its target
// since its anchor. Resolved by the player when the step starts.
function buildRestGate(exercises) {
  return {
    type: 'rest',
    measure: 'time',
    label: 'Rest',
    gateFor: exercises.map(ex => ({ id: ex.id, targetSeconds: Math.max(0, Number(ex.restSeconds) || 0) })),
  };
}

// Consecutive exercises linked with supersetWithNext form one group; others are groups of one.
function groupExercises(exercises) {
  const groups = [];
  let current = [];
  exercises.forEach((ex, i) => {
    current.push(ex);
    if (!ex.supersetWithNext || i === exercises.length - 1) {
      groups.push(current);
      current = [];
    }
  });
  return groups;
}

// Groups run round by round (A1, B1, A2, B2, …); members with fewer sets drop out of later
// rounds. Before each exercise's next set sits a rest gate for that exercise.
function buildPlaylist(routine) {
  const playlist = [];
  const groups = groupExercises(routine.exercises);

  groups.forEach((group, groupIndex) => {
    const rounds = Math.max(...group.map(ex => Math.max(1, ex.sets)));
    const meta = (ex, setIndex) => ({
      exerciseName: ex.name || 'Exercise',
      setIndex,
      setsTotal: Math.max(1, ex.sets),
      supersetSize: group.length,
    });

    for (let setIndex = 1; setIndex <= rounds; setIndex++) {
      const members = group.filter(ex => setIndex <= Math.max(1, ex.sets));
      members.forEach((ex) => {
        if (setIndex > 1) {
          playlist.push({ ...meta(ex, setIndex), stepIndex: 1, stepsInSet: 1, ...buildRestGate([ex]) });
        }
        // In a superset the rest clock runs from the end of this exercise's set, so the
        // other exercises' time counts toward it.
        const setItems = buildSetItems(ex, group.length > 1);
        setItems.forEach((raw, i) => {
          playlist.push({ ...meta(ex, setIndex), stepIndex: i + 1, stepsInSet: setItems.length, ...raw });
        });
      });
    }

    // Rest before moving on to the next exercise/superset.
    if (groupIndex < groups.length - 1) {
      const first = group[0];
      playlist.push({ ...meta(first, Math.max(1, first.sets)), stepIndex: 1, stepsInSet: 1, ...buildRestGate(group) });
    }
  });
  return playlist;
}

// anchors: exercise id → timestamp (ms) its rest clock started.
function resolveRestGate(item, anchors, now = Date.now()) {
  const remaining = item.gateFor.map(({ id, targetSeconds }) => {
    const anchor = anchors[id];
    const elapsed = anchor !== undefined ? (now - anchor) / 1000 : 0;
    return targetSeconds - elapsed;
  });
  return Math.max(0, Math.round(Math.max(...remaining)));
}

if (typeof module !== 'undefined') {
  module.exports = {
    PREPARE_SECONDS, holdsPerSet, repRestTarget, actualRestSeconds, buildSetItems, buildRestGate,
    groupExercises, buildPlaylist, resolveRestGate,
  };
}
