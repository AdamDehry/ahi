/**
 * A software WebAuthn authenticator for tests — real P-256 keys, real CBOR,
 * real ECDSA signatures. What a phone's platform authenticator hands the
 * browser, minus the fingerprint sensor. The server under test cannot tell
 * the difference, which is the point: every refusal test proves the SERVER
 * refused, not a mock.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "crypto";

// ── minimal CBOR (just what attestation + COSE keys need) ───────────────

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

type Cbor = number | string | Uint8Array | Array<[Cbor, Cbor]> | { [k: string]: Cbor };

function cbor(v: Cbor): Buffer {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") {
    const b = Buffer.from(v, "utf8");
    return Buffer.concat([head(3, b.length), b]);
  }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  const entries: Array<[Cbor, Cbor]> = Array.isArray(v) ? v : Object.entries(v);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, val]) => [cbor(k), cbor(val)])]);
}

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest();

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

export interface AssertOpts {
  /** Include the user-verified flag (the fingerprint). Default true. */
  uv?: boolean;
  /** Force the signature counter instead of advancing it. */
  counter?: number;
  /** Sign with a different key than the one registered (forgery). */
  forgeWith?: KeyObject;
  /** Pretend the ceremony ran on this origin. */
  origin?: string;
  /** Override the RP ID hash input. */
  rpId?: string;
}

export class SoftAuthenticator {
  readonly credentialId = randomBytes(32);
  private readonly privateKey: KeyObject;
  private readonly x: Buffer;
  private readonly y: Buffer;
  counter: number;

  constructor(opts: { counterStart?: number } = {}) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = privateKey;
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    this.x = Buffer.from(jwk.x, "base64url");
    this.y = Buffer.from(jwk.y, "base64url");
    this.counter = opts.counterStart ?? 0;
  }

  get id(): string {
    return b64u(this.credentialId);
  }

  /** navigator.credentials.create() → RegistrationResponseJSON */
  register(options: { challenge: string; rp: { id?: string } }, origin: string) {
    const rpId = options.rp.id ?? new URL(origin).hostname;
    const cose = cbor([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, this.x],
      [-3, this.y],
    ]);
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(this.credentialId.length);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(rpId), Buffer.from([UP | UV | AT]), counter, Buffer.alloc(16), credLen, this.credentialId, cose]);
    const attestationObject = cbor({ fmt: "none", attStmt: {}, authData });
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin, crossOrigin: false }));
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      response: {
        clientDataJSON: b64u(clientDataJSON),
        attestationObject: b64u(attestationObject),
        transports: ["internal"],
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform" as const,
    };
  }

  /** navigator.credentials.get() → AuthenticationResponseJSON */
  assert(options: { challenge: string; rpId?: string }, origin: string, opts: AssertOpts = {}) {
    const rpId = opts.rpId ?? options.rpId ?? new URL(origin).hostname;
    if (opts.counter === undefined) this.counter += 1;
    const c = opts.counter ?? this.counter;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(c);
    const flags = UP | (opts.uv === false ? 0 : UV);
    const authenticatorData = Buffer.concat([sha256(rpId), Buffer.from([flags]), counter]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: opts.origin ?? origin, crossOrigin: false }));
    const signature = sign("sha256", Buffer.concat([authenticatorData, sha256(clientDataJSON)]), opts.forgeWith ?? this.privateKey);
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      response: {
        clientDataJSON: b64u(clientDataJSON),
        authenticatorData: b64u(authenticatorData),
        signature: b64u(signature),
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform" as const,
    };
  }

  /** Same credential id, someone else's key — a forged assertion. */
  static strangerKey(): KeyObject {
    return generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  }
}
