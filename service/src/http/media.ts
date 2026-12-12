import type { Context } from "hono";
import type { AppEnv } from "./middleware";

const RANGE = /^bytes=(\d*)-(\d*)$/;

export async function media(c: Context<AppEnv>): Promise<Response> {
  const range = RANGE.exec(c.req.header("range") ?? "");
  if (!range || (!range[1] && !range[2])) {
    const whole = await c.env.ASSETS.fetch(c.req.raw);
    const res = new Response(whole.body, whole);
    res.headers.set("accept-ranges", "bytes");
    return res;
  }
  const asset = await c.env.ASSETS.fetch(new Request(c.req.url));
  const headers = new Headers(asset.headers);
  headers.set("accept-ranges", "bytes");
  if (!asset.ok) return new Response(asset.body, { status: asset.status, headers });
  const bytes = await asset.arrayBuffer();
  const size = bytes.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    headers.delete("content-length");
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-range", `bytes ${start}-${end}/${size}`);
  headers.set("content-length", String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}
