import "../../index.css";

import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

import { WorkflowGraph, type WorkflowGraphProps } from "./WorkflowGraph";
import { addChild, addReference, createEmptyWorkflowGraphState } from "./workflowGraphLogic";

const image = {
  url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
  name: "still.svg",
};
const video = { url: "data:video/mp4;base64,", type: "video/mp4", name: "clip.mp4" };

function Fixture({ onGenerate }: Pick<WorkflowGraphProps, "onGenerate">) {
  const [value, setValue] = useState(() => {
    const reference = addReference(createEmptyWorkflowGraphState(), {
      id: "ref",
      title: "Reference",
      variants: [
        { id: "still", assetId: "image" },
        { id: "clip", assetId: "video" },
      ],
    });
    return addChild(reference, "ref", { id: "frame", title: "Frame", x: 485, y: 48 });
  });
  return (
    <WorkflowGraph
      value={value}
      onChange={setValue}
      assets={{ image, video }}
      {...(onGenerate && { onGenerate })}
    />
  );
}

afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
});

function referenceCard() {
  return document.querySelector<HTMLElement>('[data-node-id="ref"]')!;
}

it("moves by pointer without scrolling to the selected card and keeps form deletion separate", async () => {
  await page.viewport(1100, 800);
  await render(<Fixture />);
  const handle = page.getByRole("button", { name: "Move: Reference" }).element();
  const box = handle.getBoundingClientRect();
  const frame = window.frameElement?.getBoundingClientRect();
  const scale = frame ? frame.width / window.innerWidth : 1;
  const x = Math.round((frame?.x ?? 0) + (box.x + box.width / 2) * scale);
  const y = Math.round((frame?.y ?? 0) + (box.y + box.height / 2) * scale);
  const endX = x + Math.round(78 * scale);
  const endY = y + Math.round(43 * scale);
  const mouse = cdp() as {
    send(
      method: "Input.dispatchMouseEvent",
      options: {
        type: "mousePressed" | "mouseMoved" | "mouseReleased";
        x: number;
        y: number;
        button: "left";
        buttons?: number;
        clickCount?: number;
      },
    ): Promise<void>;
  };
  await mouse.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    button: "left",
    x,
    y,
    clickCount: 1,
  });
  await mouse.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    button: "left",
    buttons: 1,
    x: endX,
    y: endY,
  });
  await mouse.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    button: "left",
    x: endX,
    y: endY,
    clickCount: 1,
  });
  await expect.poll(() => Math.abs(parseFloat(referenceCard().style.left) - 126)).toBeLessThan(2);
  expect(Math.abs(parseFloat(referenceCard().style.top) - 91)).toBeLessThan(2);
  expect(page.getByTestId("workflow-canvas").element().parentElement?.scrollTop).toBe(0);

  await page.getByRole("textbox", { name: "Reference" }).click();
  await userEvent.keyboard("{Backspace}");
  expect(referenceCard()).not.toBeNull();
  await page.getByRole("button", { name: /^Move: Referenc/ }).click();
  await userEvent.keyboard("{Delete}");
  await expect.poll(() => referenceCard()).toBeNull();
  await expect.element(page.getByText("No parent", { exact: true })).toBeVisible();
});

it("edits the same graph in the expanded workspace and updates connected edges on keyboard resize", async () => {
  await page.viewport(1150, 820);
  await render(<Fixture />);
  await page.getByRole("button", { name: "Expand workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "Workflow canvas" });
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().getBoundingClientRect().height).toBeGreaterThan(800);
  await dialog.getByRole("button", { name: "Resize: Reference" }).click();
  await userEvent.keyboard("{ArrowRight}{ArrowDown}");
  await expect.poll(() => referenceCard().style.width).toBe("304px");
  expect(referenceCard().style.height).not.toBe("");
  expect(dialog.element().querySelector("svg > path[d^='M 351 72']")).not.toBeNull();
  await dialog.getByRole("button", { name: "Move: Reference" }).click();
  await userEvent.keyboard("{ArrowRight}");
  await expect.poll(() => referenceCard().style.left).toBe("56px");
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(referenceCard().style.width).toBe("304px");
  await expect.element(page.getByRole("button", { name: "Expand workspace" })).toHaveFocus();
  await page.getByRole("button", { name: "Delete Reference" }).click();
  await expect.poll(() => referenceCard()).toBeNull();
});

it("applies color to image and video previews but uses the original asset for generation and download", async () => {
  await page.viewport(1150, 820);
  const generate = vi.fn();
  const downloaded = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.getAttribute("href")).toBe(video.url);
      expect(this.download).toBe(video.name);
    });
  await render(<Fixture onGenerate={generate} />);
  const preset = page.getByLabelText("Preview color preset", { exact: false });
  await preset.selectOptions("mono");
  expect(referenceCard().querySelector("img")?.style.filter).toContain("grayscale(1)");
  await page.getByRole("button", { name: "2", exact: true }).click();
  expect(referenceCard().querySelector("video")?.style.filter).toContain("grayscale(1)");
  await page.getByRole("button", { name: "Download original" }).click();
  expect(downloaded).toHaveBeenCalledOnce();
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  expect(generate).toHaveBeenCalledWith(expect.objectContaining({ id: "frame" }), video);
});
