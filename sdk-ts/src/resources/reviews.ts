import type { Change, Task } from "../types.js";
import { seg, type Caller } from "./caller.js";

export interface Waiting {
  change: { id: string; title: string; project: string } | null;
  task: Task | null;
}

export function reviews(c: Caller) {
  return {
    next: () => c.get<Waiting>(`/v1/w/${seg(c.ws)}/reviews/next`),
    record: async (change: string, task: string, choice: "left" | "right" | "tie", note?: string) =>
      (await c.send<{ change: Change }>("POST", `/v1/w/${seg(c.ws)}/changes/${seg(change)}/tasks/${seg(task)}`, note ? { choice, note } : { choice })).change,
  };
}
