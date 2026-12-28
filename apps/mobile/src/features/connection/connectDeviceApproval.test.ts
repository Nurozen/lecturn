import type { AuthPairingLink } from "@lecturn/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  connectDeviceApprovalPrompts,
  createApprovalPromptQueue,
  describeConnectDevice,
} from "./connectDeviceApproval";

const link = (id: string, createdAtMs: number, request?: AuthPairingLink["connectDeviceRequest"]) =>
  ({
    id,
    scopes: [],
    subject: "cloud-connect",
    createdAt: DateTime.makeUnsafe(createdAtMs),
    expiresAt: DateTime.makeUnsafe(createdAtMs + 600_000),
    ...(request ? { connectDeviceRequest: request } : {}),
  }) as unknown as AuthPairingLink;

describe("connectDeviceApprovalPrompts", () => {
  it("prompts for each waiting device, oldest first, and skips ordinary pairing links", () => {
    const pairingLinks = [
      link("newer", 2_000, { verificationCode: "WXYZ-2345" }),
      link("plain", 500),
      link("older", 1_000, {
        verificationCode: "ABCD-EFGH",
        client: { deviceType: "desktop", browser: "Chrome", os: "macOS" },
      }),
    ];

    const prompts = connectDeviceApprovalPrompts({
      environmentLabel: "Mac mini",
      accountEmail: null,
      pairingLinks,
    });

    expect(prompts.map((prompt) => prompt.pairingLinkId)).toEqual(["older", "newer"]);
    expect(prompts[0]?.message).toContain("macOS · Chrome wants to connect to Mac mini");
    expect(prompts[0]?.message).toContain("ABCD-EFGH");
  });

  it("names the account when several are signed in", () => {
    const [prompt] = connectDeviceApprovalPrompts({
      environmentLabel: "Mac mini",
      accountEmail: "work@example.com",
      pairingLinks: [
        link("a", 1_000, {
          verificationCode: "ABCD-EFGH",
          client: { deviceType: "desktop", browser: "Chrome", os: "macOS" },
        }),
      ],
    });

    expect(prompt?.message).toContain(
      "macOS · Chrome, signed in as work@example.com, wants to connect to Mac mini",
    );
  });
});

describe("describeConnectDevice", () => {
  it("keeps the system, browser and address beside a name the device chose", () => {
    expect(
      describeConnectDevice({
        label: "Your laptop",
        deviceType: "desktop",
        os: "Linux",
        browser: "Firefox",
        ipAddress: "203.0.113.7",
      }),
    ).toBe("Your laptop · Linux · Firefox · 203.0.113.7");
    expect(describeConnectDevice({ label: "iOS", deviceType: "mobile", os: "iOS" })).toBe("iOS");
    expect(describeConnectDevice(undefined)).toBe("Unknown device");
  });
});

describe("createApprovalPromptQueue", () => {
  it("shows the newest text of a prompt offered again, without asking twice", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ pairingLinkId: string; message: string }>(
      (prompt, answer) => {
        shown.push(prompt.message);
        answers.push(answer);
      },
    );
    const offer = (suffix: string) =>
      queue.offer([
        { pairingLinkId: "a", message: `a${suffix}` },
        { pairingLinkId: "b", message: `b${suffix}` },
      ]);

    offer("");
    offer(" with account");
    expect(shown).toEqual(["a"]);
    answers.at(-1)!("retry");
    answers.at(-1)!("done");
    answers.at(-1)!("done");
    offer(" once more");
    expect(shown).toEqual(["a", "a with account", "b with account"]);
  });

  it("shows one prompt at a time and offers a failed one again before the rest", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ pairingLinkId: string }>((prompt, answer) => {
      shown.push(prompt.pairingLinkId);
      answers.push(answer);
    });

    queue.offer([{ pairingLinkId: "a" }, { pairingLinkId: "b" }]);
    queue.offer([{ pairingLinkId: "a" }]);
    expect(shown).toEqual(["a"]);

    answers.at(-1)!("retry");
    expect(shown).toEqual(["a", "a"]);
    answers.at(-1)!("done");
    expect(shown).toEqual(["a", "a", "b"]);
  });

  it("waits for the next offer when another dialog replaced the prompt", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ pairingLinkId: string }>((prompt, answer) => {
      shown.push(prompt.pairingLinkId);
      answers.push(answer);
    });

    queue.offer([{ pairingLinkId: "a" }]);
    answers.at(-1)!("later");
    expect(shown).toEqual(["a"]);
    queue.offer([]);
    expect(shown).toEqual(["a", "a"]);
  });

  it("offers a dropped host's on-screen prompt again once the host is back", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ pairingLinkId: string; host: string }>(
      (prompt, answer) => {
        shown.push(prompt.pairingLinkId);
        answers.push(answer);
      },
    );

    queue.offer([{ pairingLinkId: "a", host: "mini" }]);
    queue.drop((prompt) => prompt.host === "mini");
    answers.at(-1)!("retry");
    expect(shown).toEqual(["a"]);
    queue.offer([{ pairingLinkId: "a", host: "mini" }]);
    expect(shown).toEqual(["a", "a"]);
  });

  it("asks once when a host drops and returns while its prompt is open", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ pairingLinkId: string }>((prompt, answer) => {
      shown.push(prompt.pairingLinkId);
      answers.push(answer);
    });

    queue.offer([{ pairingLinkId: "a" }]);
    queue.drop(() => true);
    queue.offer([{ pairingLinkId: "a" }]);
    answers.at(-1)!("retry");
    expect(shown).toEqual(["a", "a"]);
    answers.at(-1)!("done");
    queue.offer([{ pairingLinkId: "a" }]);
    expect(shown).toEqual(["a", "a"]);
  });

  it("drops a host's waiting prompts so they cannot hold up other hosts", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ pairingLinkId: string; host: string }>(
      (prompt, answer) => {
        shown.push(prompt.pairingLinkId);
        answers.push(answer);
      },
    );

    queue.offer([
      { pairingLinkId: "a", host: "mini" },
      { pairingLinkId: "b", host: "mini" },
      { pairingLinkId: "c", host: "laptop" },
    ]);
    queue.drop((prompt) => prompt.host === "mini");
    answers.at(-1)!("done");
    expect(shown).toEqual(["a", "c"]);
    // A dropped host's request can be offered again once the host is back.
    answers.at(-1)!("done");
    queue.offer([{ pairingLinkId: "b", host: "mini" }]);
    expect(shown).toEqual(["a", "c", "b"]);
  });
});
