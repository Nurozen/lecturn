// Capture-only (not for merge), the same file on both sides: is the app free to take a swipe? Every half second one line
// with the longest pause between two frames of the UI thread, the number of frames, and the longest pause of a 50 ms
// JavaScript timer. "at" is the UI thread's own clock, so a line that arrives late still names the right moment.
import { Platform } from "react-native";
import { runOnJS, runOnUI } from "react-native-reanimated";

let jsLast = 0;
let jsPause = 0;
let started = false;

const report = (at: number, pause: number, frames: number) => {
  const now = Date.now();
  console.log(`[beat] at=${at} ui=${pause} frames=${frames} js=${Math.max(jsPause, now - jsLast)} late=${now - at}`);
  jsPause = 0;
};

export const startCaptureBeats = () => {
  if (started || Platform.OS !== "ios") return;
  started = true;
  jsLast = Date.now();
  setInterval(() => {
    const now = Date.now();
    jsPause = Math.max(jsPause, now - jsLast);
    jsLast = now;
  }, 50);
  runOnUI(() => {
    "worklet";
    let last = Date.now();
    let since = last;
    let pause = 0;
    let frames = 0;
    const frame = () => {
      const now = Date.now();
      pause = Math.max(pause, now - last);
      last = now;
      frames += 1;
      if (now - since >= 500) {
        runOnJS(report)(now, pause, frames);
        since = now;
        pause = 0;
        frames = 0;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  })();
};
