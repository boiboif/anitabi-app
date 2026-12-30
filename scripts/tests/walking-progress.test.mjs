import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceToWalkingStart, matchWalkingProgress, resetWalkingContinuity } from '../../src/utils/walking-progress.ts';

// Synthetic streets in metres near Ikebukuro. No device location or routing API.
const point = (east, north = 0) => [139.712 + east / 90500, 35.73 + north / 111195];
const fix = (timestamp, east, north = 0, accuracy = 5) => ({ timestamp, coordinate: point(east, north), accuracy });
const close = (actual, expected, tolerance = 0.1) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be near ${expected}`);

function street(...legs) {
  const steps = legs.map(([coordinates, distance, duration, type = 'turn']) => ({
    coordinates,
    distance,
    duration,
    type,
    mode: 'walking',
    instruction: type,
  }));
  const coordinates = [steps[0].coordinates[0], ...steps.flatMap((step) => step.coordinates.slice(1))];
  const end = coordinates.at(-1);
  steps.push({
    coordinates: [end, end],
    distance: 0,
    duration: 0,
    type: 'arrive',
    mode: 'walking',
    instruction: 'arrive',
  });
  return {
    steps,
    coordinates,
    distance: steps.reduce((total, step) => total + step.distance, 0),
    duration: steps.reduce((total, step) => total + step.duration, 0),
  };
}

const route = street(
  [[point(0), point(20), point(100)], 100, 70, 'depart'],
  [[point(100), point(100, 40)], 40, 60],
  [[point(100, 40), point(70, 40)], 30, 20],
);
const target = route.coordinates.at(-1);
const match = (sample, last) => matchWalkingProgress(route, target, sample, last);

test('a snapped start uses the live distance, while departure from an on-road origin stays a deviation', () => {
  const origin = point(0, -30);
  close(distanceToWalkingStart(route, origin, fix(0, 0, -34)), 34);
  close(distanceToWalkingStart(route, origin, fix(1000, 0, -16)), 16);
  assert.equal(distanceToWalkingStart(route, origin, fix(2000, 0, -14)), undefined);
  assert.equal(distanceToWalkingStart(route, point(0, -12), fix(3000, 0, -34)), undefined);
});

test('joining between two vertices releases start guidance without walking back to the first vertex', () => {
  const origin = point(0, -30);
  close(distanceToWalkingStart(route, origin, fix(0, 60, -20)), Math.hypot(60, 20), 0.3);
  assert.equal(distanceToWalkingStart(route, origin, fix(1000, 60, -13)), undefined);
  assert.equal(distanceToWalkingStart(route, origin, fix(2000, 100, 27)), undefined);
});

test('projects fixes onto route segments, advances two turns and uses the individual step durations', () => {
  let result = match(fix(0, 50, 4));
  assert.equal(result.segmentIndex, 1);
  close(result.coordinate[0], point(50)[0], 1e-7);
  close(result.coordinate[1], point(50)[1], 1e-7);
  close(result.bearing, 90);
  assert.equal(result.nextStepIndex, 1);
  close(result.distanceToStep, 50);
  close(result.remainingDistance, 120);
  close(result.remainingDuration, 115);
  close(result.fraction, 50 / 170, 0.001);
  for (const east of [70, 90, 97]) result = match(fix((east - 50) * 600, east), result);
  assert.equal(result.nextStepIndex, 1);
  close(result.distanceToStep, 3);
  result = match(fix(30_000, 100), result);
  assert.equal(result.nextStepIndex, 1);
  close(result.distanceToStep, 0);
  result = match(fix(33_000, 100, 6), result);
  assert.equal(result.segmentIndex, 2);
  assert.equal(result.nextStepIndex, 2);
  close(result.distanceToStep, 34);
  close(result.remainingDuration, 71);
  close(result.bearing, 0);
  result = match(fix(48_000, 100, 31), result);
  result = match(fix(58_000, 95, 40), result);
  assert.equal(result.nextStepIndex, 3);
  close(result.bearing, 270);
  close(result.remainingDistance, 25);
  result = match(fix(67_000, 83, 40), result);
  assert.equal(result.arrived, false);
  result = match(fix(69_000, 80, 40), result);
  assert.equal(result.arrived, true);
  assert.equal(result.remainingDistance, 0);
  assert.equal(result.remainingDuration, 0);
  assert.equal(result.fraction, 1);
});

test('a reliable moving course overrides the route direction, with stale fixes ignored', () => {
  const current = match({ ...fix(2000, 19), heading: 72 });
  assert.equal(current.bearing, 72);
  assert.equal(match(fix(2000, 0), current), current);
  assert.equal(match(fix(1500, 55), current), current);
  const jitter = match(fix(3000, 14), current);
  assert.equal(jitter.offset, current.offset);
});

test('a single GPS jump onto the last leg cannot skip turns or trigger arrival', () => {
  const first = match(fix(0, 20));
  const jump = match(fix(1000, 70, 40), first);
  assert.ok(jump.uncertain);
  assert.equal(jump.arrived, false);
  assert.equal(jump.nextStepIndex, 1);
  assert.equal(jump.offset, first.offset);
  const next = match(fix(2000, 22), jump);
  assert.equal(next.uncertain, false);
  close(next.distanceToStep, 78);
  const relocated = match(fix(2000, 72, 40), jump);
  assert.equal(relocated.uncertain, false);
  assert.equal(relocated.arrived, false);
  assert.equal(relocated.nextStepIndex, 3);
});

test('nearby parallel segments and crossing streets stay on the current pass', () => {
  const loop = street(
    [[point(0), point(100)], 100, 70, 'depart'],
    [[point(100), point(100, 6), point(50, 6)], 56, 45],
    [[point(50, 6), point(50, -50)], 56, 45],
  );
  const at = (sample, previous) => matchWalkingProgress(loop, point(50, -50), sample, previous);
  const first = at(fix(0, 48));
  const crossing = at(fix(1000, 50), first);
  assert.equal(crossing.segmentIndex, 0);
  const parallel = at(fix(3000, 54, 5), crossing);
  assert.equal(parallel.segmentIndex, 0);
  assert.ok(!parallel.uncertain);
  const returning = at(fix(0, 50, -10));
  assert.equal(at(fix(6000, 50), returning).segmentIndex, 3);
});

test('sustained off-route requires three samples over five seconds, interrupted by recovery or a location gap', () => {
  const anchored = match(fix(0, 15));
  const first = match(fix(1000, 40, -38), anchored);
  assert.equal(first.uncertain, true);
  assert.equal(first.offset, anchored.offset);
  assert.equal(first.offRoute, false);
  const second = match(fix(2000, 41, -40), first);
  const fast = match(fix(3000, 42, -41), second);
  assert.equal(fast.offRoute, false);
  assert.equal(match(fix(6000, 42, -42), fast).offRoute, true);
  const recovery = match(fix(4000, 17), fast);
  assert.ok(!recovery.uncertain && !recovery.offRoute);
  assert.equal(match(fix(7000, 41, -42), recovery).offRoute, false);
  assert.equal(match(fix(7000, 41, -42), resetWalkingContinuity(fast)).offRoute, false);
  assert.equal(match(fix(20_000, 41, -42), fast).offRoute, false);
});

test('larger error circles are tolerated for route matching but not for arrival', () => {
  const noisy = match(fix(0, 20, -32, 28));
  assert.equal(noisy.uncertain, false);
  const near = match(fix(0, 76, 40));
  assert.equal(match(fix(2000, 76, 40, 28), near).arrived, false);
  assert.equal(match(fix(2000, 76, 40), resetWalkingContinuity(near)).arrived, false);
  assert.equal(match(fix(18_000, 76, 40), near).arrived, false);
  assert.equal(resetWalkingContinuity(undefined), undefined);
});

test('passing near the target early in a loop cannot count as arrival', () => {
  const loop = street([[point(0), point(100)], 100, 62, 'depart'], [[point(100), point(100, 8), point(0, 8)], 108, 70]);
  const at = (sample, previous) => matchWalkingProgress(loop, point(0, 8), sample, previous);
  const result = at(fix(2000, 3), at(fix(0, 0)));
  assert.equal(result.arrived, false);
  assert.equal(result.segmentIndex, 0);
});

test('drift across a narrow U-shaped detour cannot skip the walk, but the actual return leg can finish', () => {
  const loop = street(
    [[point(0), point(100)], 100, 70, 'depart'],
    [[point(100), point(100, 8)], 8, 6],
    [[point(100, 8), point(0, 8)], 100, 70],
  );
  const destination = point(0, 8);
  let result;
  let now = 0;
  function move(east, north, heading) {
    const sample = { ...fix(now, east, north, 8), heading };
    result = matchWalkingProgress(loop, destination, sample, result);
    now += 1000;
    return result;
  }
  assert.equal(matchWalkingProgress(loop, destination, fix(0, 0, 7.5, 8)).segmentIndex, 0);
  for (let east = 0; east <= 100; east++) {
    const current = move(east, east >= 2 && east <= 4 ? 7.5 : 0, 90);
    assert.equal(current.nextStepIndex, 1);
    assert.equal(current.arrived, false);
  }
  for (let north = 1; north <= 8; north++) move(100, north, 0);
  assert.equal(result.nextStepIndex, 2);
  for (let east = 99; east >= 16; east--) {
    move(east, 8, 270);
    assert.equal(result.arrived, false);
  }
  assert.equal(result.nextStepIndex, 3);
  assert.equal(move(14, 8, 270).arrived, false);
  assert.equal(move(13, 8, 270).arrived, true);
});

test('a long interruption lets new fixes establish the true return leg of a detour', () => {
  const loop = street([[point(0), point(100)], 100, 70, 'depart'], [[point(100), point(100, 8), point(0, 8)], 108, 76]);
  const destination = point(0, 8);
  const before = matchWalkingProgress(loop, destination, fix(0, 1, 0, 8));
  for (const last of [before, resetWalkingContinuity(before)]) {
    const first = matchWalkingProgress(loop, destination, fix(180_000, 1, 8, 8), last);
    assert.ok(first.uncertain && !first.arrived);
    const second = matchWalkingProgress(loop, destination, fix(181_000, 0, 8, 8), first);
    assert.ok(!second.uncertain && !second.arrived);
    assert.equal(second.segmentIndex, 2);
    assert.ok(matchWalkingProgress(loop, destination, fix(182_000, 0, 8, 8), second).arrived);
  }
});

test('one fix past a junction cannot hide the immediate turn or block subsequent genuine progress', () => {
  let result = match(fix(0, 96, 0, 8));
  for (const [east, north] of [
    [101, 5],
    [97, 0],
    [98, 0],
    [99, 0],
    [100, 0],
  ]) {
    result = match(fix(result.timestamp + 1000, east, north, 8), result);
    assert.equal(result.nextStepIndex, 1);
    assert.ok(!result.uncertain && result.distanceToStep <= 5);
  }
  const crossed = match(fix(6000, 100, 3, 8), result);
  assert.equal(crossed.nextStepIndex, 1);
  const confirmed = match(fix(7000, 100, 4, 8), crossed);
  assert.equal(confirmed.nextStepIndex, 2);
  close(confirmed.distanceToStep, 36);
});

test('weak fixes at the point never trigger arrival or rerouting and must be followed by two precise fixes', () => {
  for (const north of [40, 120]) {
    const destination = point(70, north);
    let result;
    for (let time = 0; time <= 6000; time += 1000) {
      result = matchWalkingProgress(route, destination, fix(time, 70, north, 25), result);
      assert.ok(result.weakAtDestination && !result.arrived && !result.offRoute && !result.uncertain);
      assert.equal(result.offCount, 0);
    }
    const precise = matchWalkingProgress(route, destination, fix(7000, 70, north, 10), result);
    assert.ok(!precise.weakAtDestination && !precise.arrived);
    const weak = matchWalkingProgress(route, destination, fix(8000, 70, north, 25), precise);
    const first = matchWalkingProgress(route, destination, fix(9000, 70, north, 20), weak);
    assert.equal(first.arrived, false);
    assert.equal(matchWalkingProgress(route, destination, fix(10_000, 70, north, 20), first).arrived, true);
  }
});

test('after reaching a snapped endpoint, walking towards the real point does not re-route to the road', () => {
  const destination = point(70, 120);
  let result;
  for (const north of [38, 40, 52, 66, 80, 95, 108, 113]) {
    result = matchWalkingProgress(route, destination, fix(north * 700, 70, north), result);
    assert.ok(!result.uncertain && !result.offRoute);
    if (north !== 113) {
      assert.ok(result.approachingDestination && !result.arrived);
      close(result.remainingDistance, 120 - north);
    }
  }
  assert.equal(result.arrived, true);
  assert.equal(result.remainingDistance, 0);
});

test('zero length sections and repeated endpoints always return finite progress', () => {
  const short = street([[point(0), point(0)], 0, 0, 'depart']);
  const first = matchWalkingProgress(short, point(0), fix(0, 0));
  const second = matchWalkingProgress(short, point(0), fix(2000, 0), first);
  assert.equal(second.arrived, true);
  assert.equal(second.nextStepIndex, 1);
  for (const value of [
    first.fraction,
    first.remainingDuration,
    first.distanceToStep,
    first.bearing,
    ...first.coordinate,
  ]) {
    assert.ok(Number.isFinite(value));
  }
});

test('a resumed fix at the actual destination beyond the road can confirm arrival without another route', () => {
  const destination = point(-60);
  const walk = street([[point(100), point(0)], 100, 60, 'depart']);
  const last = matchWalkingProgress(walk, destination, fix(0, 22));
  const first = matchWalkingProgress(walk, destination, fix(60_000, -60), resetWalkingContinuity(last));
  assert.equal(first.arrived, false);
  assert.equal(first.approachingDestination, true);
  assert.equal(matchWalkingProgress(walk, destination, fix(62_000, -61), first).arrived, true);
});

test('crossing the date line uses the short arc and produces valid map coordinates', () => {
  const destination = [-179.999, 35];
  const crossing = street([[[179.999, 35], destination], 182, 122, 'depart']);
  const half = matchWalkingProgress(crossing, destination, { coordinate: [180, 35], accuracy: 5, timestamp: 0 });
  close(half.fraction, 0.5, 0.0001);
  close(half.remainingDistance, 91);
  close(half.bearing, 90);
  close(Math.abs(half.coordinate[0]), 180);
  assert.ok(half.coordinate[0] >= -180 && half.coordinate[0] <= 180);
});
