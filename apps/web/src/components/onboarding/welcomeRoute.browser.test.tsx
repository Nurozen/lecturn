import { EnvironmentId } from "@lecturn/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

vi.mock(import("./WelcomePage"), () => ({
  WelcomePage: (({ environmentId }: { environmentId: EnvironmentId }) => (
    <p>Setting up {environmentId}</p>
  )) as never,
}));
vi.mock(import("../NoProjectsHero"), () => ({
  NoProjectsHero: (() => <p>No projects</p>) as never,
}));
vi.mock(import("../../hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => vi.fn()) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("this-server"),
  useEnvironments: (() => ({
    isReady: true,
    environments: [{ environmentId: "this-server" }, { environmentId: "laptop" }],
  })) as never,
}));

it.each([
  { returned: "laptop", shown: "laptop" },
  { returned: "removed-computer", shown: "this-server" },
])("a sign-in that returns with $returned sets up $shown", async ({ returned, shown }) => {
  const { Route } = await import("../../routes/welcome");
  const Welcome = Route.options.component!;
  await using screen = await render(<Welcome />, { router: `/welcome#agents:${returned}` });
  await expect.element(screen.getByText(`Setting up ${shown}`)).toBeVisible();
});
