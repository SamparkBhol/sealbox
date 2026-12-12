import { useEffect, useState } from "react";

export type Load<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: T };

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): Load<T> {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    fn().then(
      (data) => live && setLoad({ state: "ready", data }),
      (err: Error) => live && setLoad({ state: "error", message: err.message }),
    );
    return () => {
      live = false;
    };
  }, deps);
  return load;
}
