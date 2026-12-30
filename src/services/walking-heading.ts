import { watchHeadingAsync, type LocationHeadingObject, type LocationSubscription } from 'expo-location';

export type WalkingHeading = { degrees: number; accuracy: number };

const UPDATE_INTERVAL_MS = 100;
const MIN_CHANGE_DEGREES = 2;

function readHeading({ accuracy, trueHeading, magHeading }: LocationHeadingObject): WalkingHeading | undefined {
  if (!Number.isInteger(accuracy) || accuracy < 1 || accuracy > 3) return;
  // Expo Android uses a signed remainder after applying magnetic declination.
  // -1 is reserved by Expo for unavailable true north.
  if (trueHeading !== -1 && Number.isFinite(trueHeading) && trueHeading >= -180 && trueHeading < 360) {
    return { degrees: trueHeading < 0 ? trueHeading + 360 : trueHeading, accuracy };
  }
  if (Number.isFinite(magHeading) && magHeading >= 0 && magHeading < 360) {
    return { degrees: magHeading, accuracy };
  }
}

/** Device orientation is optional and independent of the walker's GPS course. */
export function watchWalkingHeading(onChange: (heading: WalkingHeading | undefined) => void): () => void {
  let active = true;
  let subscription: LocationSubscription | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: WalkingHeading | undefined;
  let previous: WalkingHeading | undefined;
  let lastSent = 0;

  function publish() {
    timer = undefined;
    if (!active || !pending) return;
    if (previous && previous.accuracy === pending.accuracy) {
      const change = Math.abs(previous.degrees - pending.degrees);
      if (Math.min(change, 360 - change) < MIN_CHANGE_DEGREES) return;
    }
    lastSent = Date.now();
    previous = pending;
    onChange(previous);
  }

  function receive(sample: LocationHeadingObject) {
    if (!active) return;
    pending = readHeading(sample);
    if (!pending) {
      clearTimeout(timer);
      timer = undefined;
      if (previous) onChange(undefined);
      previous = undefined;
      return;
    }
    if (timer !== undefined) return;
    // Deliver the final turn even if the sensor stops reporting once the phone is still.
    const wait = lastSent + UPDATE_INTERVAL_MS - Date.now();
    if (previous && wait > 0) timer = setTimeout(publish, wait);
    else publish();
  }

  function stop() {
    active = false;
    clearTimeout(timer);
    subscription?.remove();
    subscription = undefined;
  }

  function fail() {
    if (!active) return;
    stop();
    onChange(undefined);
  }

  async function start() {
    try {
      const handle = await watchHeadingAsync(receive, fail);
      if (active) subscription = handle;
      else handle.remove();
    } catch {
      fail();
    }
  }

  void start();
  return stop;
}
