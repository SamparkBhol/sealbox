import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { media } from "../src/http/media";
import type { AppEnv } from "../src/http/middleware";

const body = new Uint8Array(100).map((_, i) => i);
const env = { ASSETS: { fetch: async () => new Response(body, { headers: { "content-type": "video/mp4", "content-length": "100" } }) } };
const app = new Hono<AppEnv>().get("/media/*", media);
const get = (range?: string) => app.request("/media/a.mp4", { headers: range ? { range } : {} }, env as never);

describe("media", () => {
  it("serves the whole file and says it takes ranges", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect((await res.arrayBuffer()).byteLength).toBe(100);
  });

  it("serves a slice", async () => {
    const res = await get("bytes=10-19");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 10-19/100");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  });

  it("serves open and suffix ranges", async () => {
    expect((await get("bytes=95-")).headers.get("content-range")).toBe("bytes 95-99/100");
    expect((await get("bytes=-3")).headers.get("content-range")).toBe("bytes 97-99/100");
    expect((await get("bytes=0-999")).headers.get("content-range")).toBe("bytes 0-99/100");
  });

  it("refuses a range past the end", async () => {
    const res = await get("bytes=200-");
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe("bytes */100");
  });
});
