import type { ScreenRecord, ThreadMessage } from "./types.ts";

export interface ReplyUpdate {
  type: "reply";
  screenId: string;
  itemId: string;
  message: ThreadMessage;
}

export function withReply(screen: ScreenRecord, update: ReplyUpdate): ScreenRecord {
  if (screen.id !== update.screenId) return screen;
  const { itemId, message } = update;
  const thread = [...(screen.itemThreads?.[itemId] ?? [])];
  const index = thread.findIndex(m => m.id === message.id);
  if (index === -1) thread.push(message);
  else thread[index] = { ...thread[index], ...message };
  return { ...screen, itemThreads: { ...screen.itemThreads, [itemId]: thread } };
}
