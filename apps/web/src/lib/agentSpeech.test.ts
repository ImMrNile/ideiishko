import { afterEach, describe, expect, it, vi } from "vitest";

import { speakAgentText, stopAgentSpeech } from "./agentSpeech";

describe("agentSpeech", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns false when browser speech is unavailable", () => {
    expect(speakAgentText("Hello")).toBe(false);
    expect(() => stopAgentSpeech()).not.toThrow();
  });

  it("cancels the previous response and speaks bounded text", () => {
    const cancel = vi.fn();
    const speak = vi.fn();
    vi.stubGlobal("speechSynthesis", { cancel, speak });
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        lang = "";
        constructor(readonly text: string) {}
      },
    );

    expect(speakAgentText("Hello agent")).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(speak).toHaveBeenCalledOnce();
    expect(speak.mock.calls[0]![0]!.text).toBe("Hello agent");
    stopAgentSpeech();
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});
