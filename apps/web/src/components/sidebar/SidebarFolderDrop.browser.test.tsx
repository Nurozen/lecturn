import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { isEmbedLocation } from "../../embed/embedAuth";
import { SidebarFolderDrop } from "./SidebarFolderDrop";

vi.mock("../../embed/embedAuth", { spy: true });
vi.mock("../../hooks/useOpenLocalWorkspace", () => ({
  useOpenLocalWorkspace: () => ({ ready: true, open: vi.fn() }),
}));

const OVERLAY = "Dropping folders needs the desktop app";

function renderZone() {
  return render(
    <SidebarFolderDrop>
      <p>Project</p>
      <p data-stave-space="">Space</p>
    </SidebarFolderDrop>,
    // The zone never navigates.
    { router: false },
  );
}

async function dragOver(element: Element) {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File(["x"], "folder"));
  const event = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer });
  await act(async () => void element.dispatchEvent(event));
  return event;
}

it("offers the drop over a project but not over a Stave space", async () => {
  await using screen = await renderZone();
  await dragOver(screen.getByText("Project").element());
  await expect.element(screen.getByText(OVERLAY)).toBeInTheDocument();
  await dragOver(screen.getByText("Space").element());
  await expect.element(screen.getByText(OVERLAY)).not.toBeInTheDocument();
});

it("takes no folder drags in the embed pane", async () => {
  vi.mocked(isEmbedLocation).mockReturnValue(true);
  using stack = new DisposableStack();
  stack.defer(() => vi.mocked(isEmbedLocation).mockRestore());
  await using screen = await renderZone();
  const event = await dragOver(screen.getByText("Project").element());
  expect(event.defaultPrevented).toBe(false);
  await expect.element(screen.getByText(OVERLAY)).not.toBeInTheDocument();
});
