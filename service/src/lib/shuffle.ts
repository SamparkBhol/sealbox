import { fromHex, sha256 } from "./hash";

const ROUNDS = 6;

export class Shuffle {
  private readonly half: number;
  private readonly mask: number;

  constructor(
    private readonly key: Uint8Array,
    readonly size: number,
  ) {
    let bits = 2;
    while (2 ** bits < size) bits += 2;
    this.half = bits / 2;
    this.mask = 2 ** this.half - 1;
  }

  static fromHex(key: string, size: number): Shuffle {
    return new Shuffle(fromHex(key), size);
  }

  private async round(i: number, r: number): Promise<number> {
    const input = new Uint8Array(this.key.length + 5);
    input.set(this.key);
    input[this.key.length] = i;
    new DataView(input.buffer).setUint32(this.key.length + 1, r);
    const digest = await sha256(input);
    return new DataView(digest.buffer, digest.byteOffset).getUint32(0) & this.mask;
  }

  private async encrypt(x: number): Promise<number> {
    let left = Math.floor(x / 2 ** this.half);
    let right = x & this.mask;
    for (let i = 0; i < ROUNDS; i++) {
      const next = (left ^ (await this.round(i, right))) & this.mask;
      left = right;
      right = next;
    }
    return left * 2 ** this.half + right;
  }

  async at(position: number): Promise<number> {
    if (position < 0 || position >= this.size) throw new RangeError(`position ${position} is outside the pool`);
    let x = await this.encrypt(position);
    while (x >= this.size) x = await this.encrypt(x);
    return x;
  }
}
