import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { PullRequestsUnavailableState } from "./PullRequestsUnavailableState";

describe("PullRequestsUnavailableState", () => {
  it("can explain an unsupported environment without offering a futile retry", async () => {
    await using screen = await render(
      <PullRequestsUnavailableState
        title="Pull requests unavailable"
        error="Update this environment's Lecturn server to browse pull requests."
      />,
    );

    expect(screen.container.textContent).toContain("Pull requests unavailable");
    expect(screen.container.textContent).toContain("Update this environment's Lecturn server");
    expect(screen.container.textContent).not.toContain("Retry");
  });

  it("retains the retry for transient load failures", async () => {
    await using screen = await render(
      <PullRequestsUnavailableState
        error="GitHub did not answer."
        onRetry={() => {}}
        host={{ url: "https://github.com/nurozen/lecturn/pull/42", openLabel: "Open on GitHub" }}
      />,
    );

    expect(screen.container.textContent).toContain("Retry");
    expect(screen.container.textContent).toContain("Open on GitHub");
    const link = screen.container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://github.com/nurozen/lecturn/pull/42");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("can offer the browser without offering a retry", async () => {
    await using screen = await render(
      <PullRequestsUnavailableState
        error="This server cannot read the pull request."
        host={{ url: "https://github.com/nurozen/lecturn/pull/9", openLabel: "Open on GitHub" }}
      />,
    );

    expect(screen.container.textContent).toContain("Open on GitHub");
    expect(screen.container.textContent).not.toContain("Retry");
  });

  it("can offer a retry without offering GitHub", async () => {
    await using screen = await render(
      <PullRequestsUnavailableState error="The host did not answer." onRetry={() => {}} />,
    );

    expect(screen.container.textContent).toContain("Retry");
    expect(screen.container.textContent).not.toContain("Open on GitHub");
  });

  it("renders no action content without a retry or browser target", async () => {
    await using screen = await render(
      <PullRequestsUnavailableState error="This project has no known remote." />,
    );

    expect(screen.container.textContent).toContain("This project has no known remote.");
    expect(screen.container.querySelector("a")).toBeNull();
    expect(screen.container.querySelector("button")).toBeNull();
  });
});
