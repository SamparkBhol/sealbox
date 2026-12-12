import * as tl from "azure-pipelines-task-lib/task";
import type { Settings } from "./types";

function address(): { url: string; key: string } {
  const connection = tl.getInput("connection", false);
  if (connection) {
    return { url: tl.getEndpointUrlRequired(connection), key: tl.getEndpointAuthorizationParameterRequired(connection, "apitoken") };
  }
  const url = tl.getInput("url", false) ?? "";
  const key = tl.getInput("key", false) ?? "";
  if (!url || !key) throw new Error(tl.loc("NoAddress"));
  tl.setSecret(key);
  return { url, key };
}

export function settings(): Settings {
  const { url, key } = address();
  const change = (tl.getInput("change", false) ?? "").trim();
  const jira = (tl.getInput("jira", false) ?? "").trim().toUpperCase();
  if (!change && !jira) throw new Error(tl.loc("NoTarget"));
  const failOn = tl.getInput("failOn", true) === "reject" ? "reject" : "notShip";
  const minutes = Math.max(0, Number(tl.getInput("waitMinutes", false) ?? "0") || 0);
  const seconds = Math.max(5, Number(tl.getInput("pollSeconds", false) ?? "30") || 30);
  return {
    url: url.replace(/\/+$/, ""),
    key,
    workspace: tl.getInput("workspace", true)!.trim(),
    target: change ? { change } : { jira },
    failOn,
    waitMs: minutes * 60_000,
    pollMs: seconds * 1000,
  };
}
