import {webcrypto} from "node:crypto";

// Baileys (and some transitive code paths) expect a global `crypto` object with Web Crypto APIs.
// On some Node 18 runtimes this is missing, so provide a safe polyfill.
const globalWithCrypto = globalThis as any;

if (typeof globalWithCrypto.crypto === "undefined") {
  globalWithCrypto.crypto = webcrypto;
}
