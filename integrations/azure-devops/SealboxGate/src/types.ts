export type Verdict = "ship" | "reject" | "hold" | "running";

export interface GateArm {
  arm: string;
  name: string;
  decision: string;
  reasons: string[];
}

export interface Gate {
  change: string;
  verdict: Verdict;
  ship: boolean;
  done: boolean;
  arms: GateArm[];
  url: string;
}

export interface Settings {
  url: string;
  key: string;
  workspace: string;
  target: { change: string } | { jira: string };
  failOn: "notShip" | "reject";
  waitMs: number;
  pollMs: number;
}
