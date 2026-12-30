import { Profiler, type ComponentProps } from "react";

import { probeHome } from "../../lib/captureProbe";
import { HomeScreen } from "./HomeScreen";

/** Capture-only: logs the render time of every commit of the thread list. */
export function ProbedHomeScreen(props: ComponentProps<typeof HomeScreen>) {
  return (
    <Profiler id="home" onRender={probeHome}>
      <HomeScreen {...props} />
    </Profiler>
  );
}
