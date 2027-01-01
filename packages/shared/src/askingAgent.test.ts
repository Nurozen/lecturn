import { describe, expect, it } from "vite-plus/test";

import { withAskingAgent, withoutAskingAgent } from "./askingAgent.ts";

const line = 'Asked by background agent "Touch one file"';

describe("askingAgent", () => {
  it.each([
    [{ agentName: "Touch one file" }, undefined, line],
    [{ agentName: "Touch one file" }, "Not in the allow list.", `${line}. Not in the allow list.`],
    [{}, undefined, "Asked by a background agent"],
    [{}, "Not in the allow list.", "Asked by a background agent. Not in the allow list."],
    // The agent's own words, equal to Lecturn's.
    [{ agentName: "Touch one file" }, line, `${line}. ${line}`],
    [{ agentName: "Touch one file" }, `${line}. Go on.`, `${line}. ${line}. Go on.`],
  ])(
    "names the agent %j before the reason %j and takes the name out again",
    (agent, reason, shown) => {
      expect(withAskingAgent(reason, agent)).toBe(shown);
      expect(withoutAskingAgent(shown, agent)).toBe(reason);
    },
  );

  it.each([
    `Run this. ${line}`,
    `${line}, who needs it.`,
    `${line}\nGo on.`,
    'Asked by background agent "Another"',
    "Asked by a background agent. Go on.",
  ])("keeps %j, which does not start with this agent's line", (reason) => {
    expect(withoutAskingAgent(reason, { agentName: "Touch one file" })).toBe(reason);
  });
});
