import type { SerializedAccountSnapshot } from "../types";

export const TESTNET_SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";
export const NATIVE_XLM_SAC_TESTNET =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const SIMULATION_PLACEHOLDER_ACCOUNT =
  "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const VERSION_BYTE_ED25519 = 6 << 3; // 'G'
const VERSION_BYTE_CONTRACT = 2 << 3; // 'C'
const VERSION_BYTE_MUXED = 12 << 3; // 'M'

function crc16Xmodem(data: Uint8Array): number {
  let crc = 0x0000;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i]! << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

function base32Decode(str: string): Uint8Array {
  const clean = str.trim().toUpperCase().replace(/=+$/, "");
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]!);
    if (idx === -1) {
      throw new Error(`Invalid Base32 character "${clean[i]}" in StrKey.`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function encodeStrKey(versionByte: number, payload: Uint8Array): string {
  const raw = new Uint8Array(1 + payload.length + 2);
  raw[0] = versionByte;
  raw.set(payload, 1);
  const crc = crc16Xmodem(raw.subarray(0, 1 + payload.length));
  raw[1 + payload.length] = crc & 0xff;
  raw[2 + payload.length] = (crc >>> 8) & 0xff;
  return base32Encode(raw);
}

export function decodeStrKey(
  address: string,
  expectedVersion: number,
): Uint8Array {
  const raw = base32Decode(address);
  if (raw.length < 4) {
    throw new Error(`Invalid StrKey length for "${address}".`);
  }
  if (raw[0] !== expectedVersion) {
    throw new Error(`Unexpected StrKey version byte for "${address}".`);
  }
  const body = raw.subarray(0, raw.length - 2);
  const expectedCrc = crc16Xmodem(body);
  const actualCrc = raw[raw.length - 2]! | (raw[raw.length - 1]! << 8);
  if (expectedCrc !== actualCrc) {
    throw new Error(`Invalid StrKey CRC16 checksum for "${address}".`);
  }
  return raw.subarray(1, raw.length - 2);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function stroopsToXlmString(stroops: bigint): string {
  const neg = stroops < 0n;
  const abs = neg ? -stroops : stroops;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}

class XdrWriter {
  private chunks: Uint8Array[] = [];

  u32(val: number): void {
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, val >>> 0, false);
    this.chunks.push(buf);
  }

  i64(val: bigint): void {
    const buf = new Uint8Array(8);
    new DataView(buf.buffer).setBigInt64(0, val, false);
    this.chunks.push(buf);
  }

  raw(bytes: Uint8Array): void {
    this.chunks.push(bytes);
  }

  opaque(bytes: Uint8Array): void {
    this.u32(bytes.length);
    this.chunks.push(bytes);
    const pad = (4 - (bytes.length % 4)) % 4;
    if (pad > 0) {
      this.chunks.push(new Uint8Array(pad));
    }
  }

  str(value: string): void {
    this.opaque(new TextEncoder().encode(value));
  }

  scAddress(address: string): void {
    const trimmed = address.trim().toUpperCase();
    if (trimmed.startsWith("C")) {
      const payload = decodeStrKey(trimmed, VERSION_BYTE_CONTRACT);
      this.u32(1); // SC_ADDRESS_TYPE_CONTRACT
      this.raw(payload);
      return;
    }
    if (trimmed.startsWith("G")) {
      const payload = decodeStrKey(trimmed, VERSION_BYTE_ED25519);
      this.u32(0); // SC_ADDRESS_TYPE_ACCOUNT
      this.u32(0); // PUBLIC_KEY_TYPE_ED25519
      this.raw(payload);
      return;
    }
    throw new Error(`Unsupported Stellar address "${address}".`);
  }

  scValAddress(address: string): void {
    this.u32(18); // SCV_ADDRESS
    this.scAddress(address);
  }

  toUint8Array(): Uint8Array {
    let total = 0;
    for (const c of this.chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
}

class XdrReader {
  private readonly view: DataView;
  private offset = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u32(): number {
    const val = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return val;
  }

  i32(): number {
    const val = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return val;
  }

  u64(): bigint {
    const val = this.view.getBigUint64(this.offset, false);
    this.offset += 8;
    return val;
  }

  i64(): bigint {
    const val = this.view.getBigInt64(this.offset, false);
    this.offset += 8;
    return val;
  }

  fixed(length: number): Uint8Array {
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  opaque(): Uint8Array {
    const len = this.u32();
    const data = this.fixed(len);
    const pad = (4 - (len % 4)) % 4;
    this.offset += pad;
    return data;
  }

  str(): string {
    return new TextDecoder().decode(this.opaque());
  }

  scAddress(): string {
    const addrType = this.u32();
    if (addrType === 0) {
      // SC_ADDRESS_TYPE_ACCOUNT -> PublicKey (ED25519 = 0) + 32 bytes
      const keyType = this.u32();
      if (keyType !== 0) {
        throw new Error(`Unsupported PublicKeyType ${keyType}`);
      }
      return encodeStrKey(VERSION_BYTE_ED25519, this.fixed(32));
    }
    if (addrType === 1) {
      // SC_ADDRESS_TYPE_CONTRACT -> 32 bytes
      return encodeStrKey(VERSION_BYTE_CONTRACT, this.fixed(32));
    }
    if (addrType === 2) {
      // SC_ADDRESS_TYPE_MUXED_ACCOUNT -> MuxedEd25519Account (id: u64, ed25519: 32 bytes)
      const id = this.u64();
      const ed25519 = this.fixed(32);
      const payload = new Uint8Array(40);
      payload.set(ed25519, 0);
      new DataView(payload.buffer).setBigUint64(32, id, false);
      return encodeStrKey(VERSION_BYTE_MUXED, payload);
    }
    throw new Error(`Unsupported SCAddressType ${addrType}`);
  }

  scVal(): unknown {
    const type = this.u32();
    switch (type) {
      case 0: // SCV_BOOL
        return this.u32() !== 0;
      case 1: // SCV_VOID
        return null;
      case 2: {
        // SCV_ERROR
        const errType = this.u32();
        const code = this.u32();
        return { errorType: errType, code };
      }
      case 3: // SCV_U32
        return this.u32();
      case 4: // SCV_I32
        return this.i32();
      case 5: // SCV_U64
      case 7: // SCV_TIMEPOINT
      case 8: // SCV_DURATION
        return this.u64();
      case 6: // SCV_I64
        return this.i64();
      case 9: {
        // SCV_U128
        const hi = this.u64();
        const lo = this.u64();
        return (hi << 64n) | lo;
      }
      case 10: {
        // SCV_I128
        const hi = this.i64();
        const lo = this.u64();
        return (hi << 64n) | lo;
      }
      case 13: // SCV_BYTES
        return Uint8Array.from(this.opaque());
      case 14: // SCV_STRING
      case 15: // SCV_SYMBOL
        return this.str();
      case 16: {
        // SCV_VEC
        const present = this.u32();
        if (present === 0) return [];
        const len = this.u32();
        const items: unknown[] = [];
        for (let i = 0; i < len; i++) {
          items.push(this.scVal());
        }
        return items;
      }
      case 17: {
        // SCV_MAP
        const present = this.u32();
        if (present === 0) return {};
        const len = this.u32();
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < len; i++) {
          const key = String(this.scVal());
          obj[key] = this.scVal();
        }
        return obj;
      }
      case 18: // SCV_ADDRESS
        return this.scAddress();
      default:
        throw new Error(`Unsupported SCValType ${type}`);
    }
  }
}

/**
 * Builds an unsigned Stellar TransactionEnvelope XDR (base64) for a single read-only
 * `InvokeHostFunctionOp` contract simulation against Soroban RPC.
 */
export function buildReadOnlySimulateTxXdr(
  contractId: string,
  method: string,
  addressArgs: string[] = [],
): string {
  const writer = new XdrWriter();
  const dummyPub = decodeStrKey(
    SIMULATION_PLACEHOLDER_ACCOUNT,
    VERSION_BYTE_ED25519,
  );

  // EnvelopeType::ENVELOPE_TYPE_TX = 2
  writer.u32(2);
  // Transaction.sourceAccount (MuxedAccount::KEY_TYPE_ED25519 = 0)
  writer.u32(0);
  writer.raw(dummyPub);
  // Transaction.fee = 100 stroops
  writer.u32(100);
  // Transaction.seqNum = 0
  writer.i64(0n);
  // Transaction.cond = PRECOND_NONE (0)
  writer.u32(0);
  // Transaction.memo = MEMO_NONE (0)
  writer.u32(0);
  // Transaction.operations.length = 1
  writer.u32(1);
  // Operation.sourceAccount = none (0)
  writer.u32(0);
  // Operation.body = INVOKE_HOST_FUNCTION (24)
  writer.u32(24);
  // HostFunctionType = HOST_FUNCTION_TYPE_INVOKE_CONTRACT (0)
  writer.u32(0);
  // InvokeContractArgs.contractAddress
  writer.scAddress(contractId);
  // InvokeContractArgs.functionName
  writer.str(method);
  // InvokeContractArgs.args
  writer.u32(addressArgs.length);
  for (const addr of addressArgs) {
    writer.scValAddress(addr);
  }
  // InvokeHostFunctionOp.auth.length = 0
  writer.u32(0);
  // Transaction.ext = 0
  writer.u32(0);
  // TransactionV1Envelope.signatures.length = 0
  writer.u32(0);

  return bytesToBase64(writer.toUint8Array());
}

export function decodeScValBase64(xdrBase64: string): unknown {
  const reader = new XdrReader(base64ToBytes(xdrBase64));
  return reader.scVal();
}

interface JsonRpcResponse<T> {
  jsonrpc: string;
  id: number | string;
  result?: T;
  error?: { code: number; message: string };
}

async function sorobanRpcCall<T>(
  rpcUrl: string,
  method: string,
  params?: unknown,
  timeoutMs = 10_000,
): Promise<T> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        ...(params !== undefined ? { params } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`Soroban RPC HTTP ${res.status}`);
    }
    const payload = (await res.json()) as JsonRpcResponse<T>;
    if (payload.error) {
      throw new Error(
        `Soroban RPC error (${payload.error.code}): ${payload.error.message}`,
      );
    }
    if (payload.result === undefined) {
      throw new Error(`Soroban RPC "${method}" returned an empty result.`);
    }
    return payload.result;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

interface SimulateResult {
  error?: string;
  latestLedger?: number;
  results?: Array<{ xdr?: string }>;
}

interface LatestLedgerResult {
  sequence: number;
  closeTime?: string | number;
}

async function simulateContractRead(
  rpcUrl: string,
  contractId: string,
  method: string,
  addressArgs: string[] = [],
  timeoutMs = 10_000,
): Promise<unknown> {
  const transaction = buildReadOnlySimulateTxXdr(
    contractId,
    method,
    addressArgs,
  );
  const sim = await sorobanRpcCall<SimulateResult>(
    rpcUrl,
    "simulateTransaction",
    { transaction },
    timeoutMs,
  );
  if (sim.error) {
    throw new Error(`Simulation failed for ${method}: ${sim.error}`);
  }
  const xdrVal = sim.results?.[0]?.xdr;
  if (!xdrVal) {
    throw new Error(`No return value from ${contractId}.${method}`);
  }
  return decodeScValBase64(xdrVal);
}

function asBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" || typeof value === "string") {
    return BigInt(value);
  }
  throw new Error(`Expected bigint-compatible value for "${field}".`);
}

function contractLinks(contractId: string) {
  return {
    stellarExpert: `https://stellar.expert/explorer/testnet/contract/${contractId}`,
    stellarLab: `https://lab.stellar.org/r/testnet/contract/${contractId}`,
  };
}

/**
 * Fetches a real, live read-only `SerializedAccountSnapshot` directly from public
 * Stellar Testnet Soroban RPC (`https://soroban-testnet.stellar.org`) with zero backend.
 */
export async function fetchDirectTestnetSnapshot(
  accountContractId: string,
  options?: {
    rpcUrl?: string;
    tokenContractId?: string;
    timeoutMs?: number;
  },
): Promise<SerializedAccountSnapshot> {
  const contractId = accountContractId.trim().toUpperCase();
  const rpcUrl = options?.rpcUrl ?? TESTNET_SOROBAN_RPC_URL;
  const timeoutMs = options?.timeoutMs ?? 10_000;

  const [configRaw, policyRaw, spendRaw, allowlistRaw, nonceRaw, latestLedger] =
    await Promise.all([
      simulateContractRead(rpcUrl, contractId, "get_config", [], timeoutMs),
      simulateContractRead(rpcUrl, contractId, "get_policy", [], timeoutMs),
      simulateContractRead(rpcUrl, contractId, "get_spend_state", [], timeoutMs),
      simulateContractRead(rpcUrl, contractId, "get_allowlist", [], timeoutMs),
      simulateContractRead(rpcUrl, contractId, "get_nonce", [], timeoutMs),
      sorobanRpcCall<LatestLedgerResult>(
        rpcUrl,
        "getLatestLedger",
        undefined,
        timeoutMs,
      ),
    ]);

  const config = configRaw as Record<string, unknown>;
  const policy = policyRaw as Record<string, unknown>;
  const spend = spendRaw as Record<string, unknown>;
  const allowlist = Array.isArray(allowlistRaw)
    ? allowlistRaw.map((entry) => String(entry))
    : [];

  const guardianContractId = String(config.guardian ?? "");
  if (!guardianContractId.startsWith("C")) {
    throw new Error(
      `Contract ${contractId} did not return a valid OrbitGuard PqGuardian address.`,
    );
  }

  const tokenFromContract =
    typeof config.token === "string" && config.token.startsWith("C")
      ? config.token
      : null;
  const effectiveToken =
    options?.tokenContractId ?? tokenFromContract ?? NATIVE_XLM_SAC_TESTNET;

  let tokenBalanceStroops: bigint | null = null;
  if (effectiveToken) {
    try {
      const balRaw = await simulateContractRead(
        rpcUrl,
        effectiveToken,
        "balance",
        [contractId],
        timeoutMs,
      );
      tokenBalanceStroops = asBigInt(balRaw, "balance");
    } catch {
      tokenBalanceStroops = null;
    }
  }

  const dailyLimit = asBigInt(policy.daily_limit, "daily_limit");
  const maxPerTx = asBigInt(policy.max_per_tx, "max_per_tx");
  const windowSeconds = asBigInt(policy.window_seconds, "window_seconds");
  const windowStart = asBigInt(spend.window_start, "window_start");
  const windowSpent = asBigInt(spend.window_spent, "window_spent");
  const remainingDaily = asBigInt(spend.remaining_daily, "remaining_daily");
  const totalSpent = asBigInt(spend.total_spent, "total_spent");
  const txCount = asBigInt(spend.tx_count, "tx_count");
  const lastSpendTs = asBigInt(spend.last_spend_ts, "last_spend_ts");
  const windowResetsAt = asBigInt(spend.window_resets_at, "window_resets_at");
  const guardianNonce = asBigInt(nonceRaw, "nonce");

  const agentKeyBytes =
    config.agent_public_key instanceof Uint8Array
      ? config.agent_public_key
      : new Uint8Array();

  const closeTimeNum = Number(latestLedger.closeTime);
  const ledgerTimestamp =
    Number.isFinite(closeTimeNum) && closeTimeNum > 0
      ? Math.floor(closeTimeNum)
      : Math.floor(Date.now() / 1000);

  return {
    accountContractId: contractId,
    accountLinks: contractLinks(contractId),
    guardianContractId,
    guardianLinks: contractLinks(guardianContractId),
    frozen: Boolean(config.frozen),
    activeAgentPublicKeyHex: bytesToHex(agentKeyBytes),
    delegateAgent:
      typeof config.delegate_agent === "string" ? config.delegate_agent : null,
    tokenContractId: effectiveToken,
    guardianNonce: guardianNonce.toString(),
    policy: {
      dailyLimitStroops: dailyLimit.toString(),
      dailyLimitXlm: stroopsToXlmString(dailyLimit),
      maxPerTxStroops: maxPerTx.toString(),
      maxPerTxXlm: stroopsToXlmString(maxPerTx),
      windowSeconds: windowSeconds.toString(),
      merchantCount: Number(policy.merchant_count ?? allowlist.length),
    },
    spendState: {
      windowStart: windowStart.toString(),
      windowSpentStroops: windowSpent.toString(),
      windowSpentXlm: stroopsToXlmString(windowSpent),
      remainingDailyStroops: remainingDaily.toString(),
      remainingDailyXlm: stroopsToXlmString(remainingDaily),
      totalSpentStroops: totalSpent.toString(),
      totalSpentXlm: stroopsToXlmString(totalSpent),
      txCount: txCount.toString(),
      lastSpendTs: lastSpendTs.toString(),
      windowResetsAt: windowResetsAt.toString(),
    },
    allowlist,
    tokenBalanceStroops:
      tokenBalanceStroops !== null ? tokenBalanceStroops.toString() : null,
    tokenBalanceXlm:
      tokenBalanceStroops !== null
        ? stroopsToXlmString(tokenBalanceStroops)
        : null,
    ledgerSequence: Number(latestLedger.sequence ?? 0),
    ledgerTimestamp,
  };
}
