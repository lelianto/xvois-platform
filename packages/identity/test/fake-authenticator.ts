import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest();
const FLAGS = { present: 0x01, verified: 0x04, attested: 0x40 };

interface Options {
  /** What the browser reports as the page. */
  origin?: string;
  userVerified?: boolean;
  /** Overrides the counter that the authenticator would send. */
  counter?: number;
  rpId?: string;
}

/** A passkey in software: it signs like a phone or a security key would, for tests without a browser. */
export function createAuthenticator(settings: { origin: string; rpId: string; countsUses?: boolean }) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const id = randomBytes(32);
  let counter = 0;
  let userHandle: string | undefined;

  const clientData = (type: string, challenge: string, origin: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  function authData(options: Options, attested?: Uint8Array): Buffer {
    const flags = FLAGS.present | (options.userVerified === false ? 0 : FLAGS.verified) | (attested ? FLAGS.attested : 0);
    if (settings.countsUses && !attested) counter += 1;
    const count = Buffer.alloc(4);
    count.writeUInt32BE(options.counter ?? counter);
    return Buffer.concat([sha256(options.rpId ?? settings.rpId), Buffer.from([flags]), count, attested ?? Buffer.alloc(0)]);
  }
  const common = { id: id.toString("base64url"), rawId: id.toString("base64url"), type: "public-key" as const, clientExtensionResults: {} };

  return {
    credentialId: common.id,
    /** `navigator.credentials.create()`. */
    create(request: { challenge: string; user: { id: string } }, options: Options = {}) {
      userHandle = request.user.id;
      const key = new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, new Uint8Array(Buffer.from(jwk.x ?? "", "base64url"))],
        [-3, new Uint8Array(Buffer.from(jwk.y ?? "", "base64url"))],
      ]);
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      const attested = Buffer.concat([Buffer.alloc(16), length, id, isoCBOR.encode(key as never)]);
      const attestation = new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", new Uint8Array(authData(options, attested))],
      ]);
      return {
        ...common,
        response: {
          clientDataJSON: clientData("webauthn.create", request.challenge, options.origin ?? settings.origin).toString("base64url"),
          attestationObject: Buffer.from(isoCBOR.encode(attestation as never)).toString("base64url"),
          transports: ["internal"],
        },
      };
    },
    /** `navigator.credentials.get()`. */
    get(request: { challenge: string }, options: Options & { userHandle?: string | null } = {}) {
      const client = clientData("webauthn.get", request.challenge, options.origin ?? settings.origin);
      const data = authData(options);
      const signature = createSign("SHA256")
        .update(Buffer.concat([data, sha256(client)]))
        .sign(privateKey);
      const handle = options.userHandle === undefined ? userHandle : options.userHandle;
      return {
        ...common,
        response: {
          clientDataJSON: client.toString("base64url"),
          authenticatorData: data.toString("base64url"),
          signature: signature.toString("base64url"),
          ...(handle ? { userHandle: handle } : {}),
        },
      };
    },
  };
}
