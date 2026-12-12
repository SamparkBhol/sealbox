import type { ChangeRow, NewProject, Project } from "../types.js";
import { seg, type Caller } from "./caller.js";

export function projects(c: Caller) {
  const base = `/v1/w/${seg(c.ws)}/projects`;
  return {
    create: async (input: NewProject) => (await c.send<{ project: Project }>("POST", base, input)).project,
    list: async () => (await c.get<{ projects: Project[] }>(base)).projects,
    get: (slug: string) => c.get<{ project: Project; changes: ChangeRow[] }>(`${base}/${seg(slug)}`),
    publish: async (slug: string, isPublic: boolean) => (await c.send<{ project: Project }>("PATCH", `${base}/${seg(slug)}`, { isPublic })).project,
  };
}
