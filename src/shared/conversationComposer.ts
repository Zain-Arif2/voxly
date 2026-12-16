export interface ConversationEnterEvent {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode: number;
}

export function shouldInterceptConversationEnter(event: ConversationEnterEvent): boolean {
  return event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== 229;
}

export function shouldSubmitConversationEnter(
  event: ConversationEnterEvent,
  message: string,
  sending: boolean,
): boolean {
  return shouldInterceptConversationEnter(event) && Boolean(message.trim()) && !sending;
}
