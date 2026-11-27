// FILE: agentSpeech.ts
// Purpose: Safe browser speech output for agent voice conversations.
// Layer: Agent voice helper

import { i18n } from "~/i18n";

export function speakAgentText(text: string): boolean {
  const content = text.trim();
  if (
    !content ||
    typeof speechSynthesis === "undefined" ||
    typeof SpeechSynthesisUtterance === "undefined"
  ) {
    return false;
  }
  const utterance = new SpeechSynthesisUtterance(content.slice(0, 4_000));
  utterance.lang = i18n.language === "ru" ? "ru-RU" : "en-US";
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
  return true;
}

export function stopAgentSpeech(): void {
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
}
