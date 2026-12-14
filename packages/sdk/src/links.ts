import { STROOPS_PER_XLM, type StellarNetworkName } from "./constants.js";

export interface ExplorerLinks {
  stellarExpert: string;
  stellarLab: string;
  horizon?: string;
}

export function stellarExpertTxUrl(
  txHash: string,
  network: StellarNetworkName = "testnet",
): string {
  return `https://stellar.expert/explorer/${network}/tx/${txHash}`;
}

export function stellarExpertContractUrl(
  contractId: string,
  network: StellarNetworkName = "testnet",
): string {
  return `https://stellar.expert/explorer/${network}/contract/${contractId}`;
}

export function stellarExpertAccountUrl(
  accountId: string,
  network: StellarNetworkName = "testnet",
): string {
  return `https://stellar.expert/explorer/${network}/account/${accountId}`;
}

export function stellarLabContractUrl(
  contractId: string,
  network: StellarNetworkName = "testnet",
): string {
  const labNetwork = network === "public" ? "mainnet" : "testnet";
  return `https://lab.stellar.org/r/${labNetwork}/contract/${contractId}`;
}

export function stellarLabTxUrl(
  txHash: string,
  network: StellarNetworkName = "testnet",
): string {
  const labNetwork = network === "public" ? "mainnet" : "testnet";
  return `https://lab.stellar.org/r/${labNetwork}/tx/${txHash}`;
}

export function horizonTxUrl(
  txHash: string,
  network: StellarNetworkName = "testnet",
): string {
  const host =
    network === "public"
      ? "https://horizon.stellar.org"
      : "https://horizon-testnet.stellar.org";
  return `${host}/transactions/${txHash}`;
}

export function formatTxLinks(
  txHash: string,
  network: StellarNetworkName = "testnet",
): ExplorerLinks {
  return {
    stellarExpert: stellarExpertTxUrl(txHash, network),
    stellarLab: stellarLabTxUrl(txHash, network),
    horizon: horizonTxUrl(txHash, network),
  };
}

export function formatContractLinks(
  contractId: string,
  network: StellarNetworkName = "testnet",
): ExplorerLinks {
  return {
    stellarExpert: stellarExpertContractUrl(contractId, network),
    stellarLab: stellarLabContractUrl(contractId, network),
  };
}

/** Converts stroops (7 decimals) into a canonical human-readable XLM decimal string. */
export function stroopsToXlm(stroops: bigint | string | number): string {
  const value = typeof stroops === "bigint" ? stroops : BigInt(stroops);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / STROOPS_PER_XLM;
  const frac = abs % STROOPS_PER_XLM;
  const fracStr = frac.toString().padStart(7, "0").replace(/0+$/, "");
  const formatted = fracStr.length > 0 ? `${whole}.${fracStr}` : `${whole}`;
  return negative ? `-${formatted}` : formatted;
}

/** Converts a decimal XLM string or number into integer stroops without float precision loss. */
export function xlmToStroops(xlm: string | number): bigint {
  const raw = typeof xlm === "number" ? xlm.toString() : xlm.trim();
  if (!/^-?\d+(\.\d{1,7})?$/.test(raw)) {
    throw new RangeError(
      `Invalid XLM amount "${raw}": expected decimal with up to 7 fractional digits`,
    );
  }
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw;
  const [wholePart = "0", fracPart = ""] = unsigned.split(".");
  const paddedFrac = fracPart.padEnd(7, "0");
  const stroops = BigInt(wholePart) * STROOPS_PER_XLM + BigInt(paddedFrac);
  return negative ? -stroops : stroops;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export function hexToBytes(hex: string): Uint8Array {
  const normalized = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (normalized.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(normalized)) {
    throw new RangeError(`Invalid hex string: "${hex}"`);
  }
  return Uint8Array.from(Buffer.from(normalized, "hex"));
}
