import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TESTNET_SOROBAN_RPC_URL,
  buildReadOnlySimulateTxXdr,
  decodeScValBase64,
  decodeStrKey,
  encodeStrKey,
  fetchDirectTestnetSnapshot,
} from "../src/lib/directRpc";

function encodeU32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function encodeI64(n: bigint): number[] {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setBigInt64(0, n, false);
  return [...new Uint8Array(buf)];
}

function encodeU64(n: bigint): number[] {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setBigUint64(0, n, false);
  return [...new Uint8Array(buf)];
}

function encodeOpaque(bytes: Uint8Array): number[] {
  const pad = (4 - (bytes.length % 4)) % 4;
  return [...encodeU32(bytes.length), ...bytes, ...new Array<number>(pad).fill(0)];
}

function encodeSymbol(name: string): number[] {
  return [...encodeU32(15), ...encodeOpaque(new TextEncoder().encode(name))];
}

function encodeAddressScVal(addr: string): number[] {
  if (addr.startsWith("C")) {
    const raw = decodeStrKey(addr, 2 << 3);
    return [...encodeU32(18), ...encodeU32(1), ...raw];
  }
  const raw = decodeStrKey(addr, 6 << 3);
  return [...encodeU32(18), ...encodeU32(0), ...encodeU32(0), ...raw];
}

function encodeI128ScVal(val: bigint): number[] {
  const hi = val >> 64n;
  const lo = val & 0xffff_ffff_ffff_ffffn;
  return [...encodeU32(10), ...encodeI64(hi), ...encodeU64(lo)];
}

function encodeU64ScVal(val: bigint): number[] {
  return [...encodeU32(5), ...encodeU64(val)];
}

function encodeU32ScVal(val: number): number[] {
  return [...encodeU32(3), ...encodeU32(val)];
}

function encodeBoolScVal(val: boolean): number[] {
  return [...encodeU32(0), ...encodeU32(val ? 1 : 0)];
}

function encodeVoidScVal(): number[] {
  return encodeU32(1);
}

function encodeBytesScVal(bytes: Uint8Array): number[] {
  return [...encodeU32(13), ...encodeOpaque(bytes)];
}

function encodeMapScVal(entries: Array<[string, number[]]>): number[] {
  const out: number[] = [...encodeU32(17), ...encodeU32(1), ...encodeU32(entries.length)];
  for (const [k, v] of entries) {
    out.push(...encodeSymbol(k), ...v);
  }
  return out;
}

function encodeVecScVal(items: number[][]): number[] {
  const out: number[] = [...encodeU32(16), ...encodeU32(1), ...encodeU32(items.length)];
  for (const item of items) {
    out.push(...item);
  }
  return out;
}

function toBase64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}

describe("Browser-Direct Stellar Testnet RPC Client (Zero Backend)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("round-trips Stellar C... and G... StrKey addresses and builds valid simulateTransaction XDR", () => {
    const accountId = "CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC";
    const merchantId = "GCQHI2ZCGF6DRER2QVFDJN5OM6U5MJUKPYPXYZZKPOQD5UDV7N7S7IZA";

    const rawContract = decodeStrKey(accountId, 2 << 3);
    expect(rawContract.length).toBe(32);
    expect(encodeStrKey(2 << 3, rawContract)).toBe(accountId);

    const rawAccount = decodeStrKey(merchantId, 6 << 3);
    expect(rawAccount.length).toBe(32);
    expect(encodeStrKey(6 << 3, rawAccount)).toBe(merchantId);

    const txXdr = buildReadOnlySimulateTxXdr(accountId, "get_config");
    expect(txXdr.length).toBeGreaterThan(80);
    expect(() => atob(txXdr)).not.toThrow();

    const decodedI128 = decodeScValBase64(toBase64(encodeI128ScVal(250_000_000n)));
    expect(decodedI128).toBe(250_000_000n);
  });

  it("reads full OrbitGuardAccount snapshot directly from Soroban JSON-RPC", async () => {
    const accountId = "CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC";
    const guardianId = "CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G";
    const tokenId = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    const merchant = "GCQHI2ZCGF6DRER2QVFDJN5OM6U5MJUKPYPXYZZKPOQD5UDV7N7S7IZA";

    const configXdr = toBase64(
      encodeMapScVal([
        ["agent_public_key", encodeBytesScVal(new Uint8Array(32).fill(0xab))],
        ["delegate_agent", encodeVoidScVal()],
        ["frozen", encodeBoolScVal(false)],
        ["guardian", encodeAddressScVal(guardianId)],
        ["token", encodeAddressScVal(tokenId)],
      ]),
    );
    const policyXdr = toBase64(
      encodeMapScVal([
        ["daily_limit", encodeI128ScVal(1_000_000_000n)],
        ["max_per_tx", encodeI128ScVal(250_000_000n)],
        ["merchant_count", encodeU32ScVal(1)],
        ["window_seconds", encodeU64ScVal(86_400n)],
      ]),
    );
    const spendXdr = toBase64(
      encodeMapScVal([
        ["last_spend_ts", encodeU64ScVal(1_797_400_000n)],
        ["remaining_daily", encodeI128ScVal(850_000_000n)],
        ["total_spent", encodeI128ScVal(150_000_000n)],
        ["tx_count", encodeU64ScVal(2n)],
        ["window_resets_at", encodeU64ScVal(1_797_486_400n)],
        ["window_spent", encodeI128ScVal(150_000_000n)],
        ["window_start", encodeU64ScVal(1_797_400_000n)],
      ]),
    );
    const allowlistXdr = toBase64(encodeVecScVal([encodeAddressScVal(merchant)]));
    const nonceXdr = toBase64(encodeU64ScVal(4n));
    const balanceXdr = toBase64(encodeI128ScVal(485_000_000n));

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      expect(String(input)).toBe(TESTNET_SOROBAN_RPC_URL);
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        method: string;
        params?: { transaction?: string };
      };
      if (body.method === "getLatestLedger") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { sequence: 6282700, closeTime: "1797437000" },
          }),
          { status: 200 },
        );
      }

      const rawTx = atob(body.params?.transaction ?? "");
      let xdr = balanceXdr;
      if (rawTx.includes("get_config")) xdr = configXdr;
      else if (rawTx.includes("get_policy")) xdr = policyXdr;
      else if (rawTx.includes("get_spend_state")) xdr = spendXdr;
      else if (rawTx.includes("get_allowlist")) xdr = allowlistXdr;
      else if (rawTx.includes("get_nonce")) xdr = nonceXdr;

      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { latestLedger: 6282700, results: [{ xdr }] },
        }),
        { status: 200 },
      );
    });

    const snap = await fetchDirectTestnetSnapshot(accountId);
    expect(snap.accountContractId).toBe(accountId);
    expect(snap.guardianContractId).toBe(guardianId);
    expect(snap.frozen).toBe(false);
    expect(snap.guardianNonce).toBe("4");
    expect(snap.policy.dailyLimitXlm).toBe("100");
    expect(snap.policy.maxPerTxXlm).toBe("25");
    expect(snap.spendState.windowSpentXlm).toBe("15");
    expect(snap.spendState.remainingDailyXlm).toBe("85");
    expect(snap.allowlist).toEqual([merchant]);
    expect(snap.tokenBalanceXlm).toBe("48.5");
    expect(snap.ledgerSequence).toBe(6282700);
  });
});
