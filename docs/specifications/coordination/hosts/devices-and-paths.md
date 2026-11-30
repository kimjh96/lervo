# Devices and network paths

Status: `proposed`
As of: 2026-11-30

This page belongs to [the hosts contract](../hosts.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). It covers how a device or worker pairs with the Hub, how it reaches the Hub, and what the phone does.

## Keys

- **The Hub key.** The Hub has a long-lived Ed25519 identity key. Its fingerprint is pinned by every paired host. Moving the Hub changes it only through the signed handover record ([moving the Hub](../hosts.md#moving-the-hub)).
- **A host key.** Every device and worker creates its own Ed25519 key when it pairs. The private key never leaves the host:
  - The ADE on macOS keeps it in the Keychain.
  - The ADE and `lervo` on Linux and WSL keep it in an owner-only file (mode 0600) under the Lervo home.
  - The phone PWA keeps it as a non-extractable WebCrypto key in the browser's storage for the app's origin.
- No password exists anywhere in pairing or sign-in. Disconnecting a host removes its public key from the registry, and its open connections close at once. Other hosts are unaffected.

## Pairing

### A device, by QR

1. The owner presses "Add a device" in the Hosts sheet on a host that is already paired.
2. The Hub creates a pairing: a 128-bit one-time secret that expires in 5 minutes. A new code replaces the previous one.
3. The sheet shows a QR code with the Hub's routing ID, the Hub key fingerprint, the secret, and the path hints.
4. The device scans it, creates its key, and opens a channel to the Hub by the [path order](#path-order). It proves the secret and signs a challenge with its new key.
5. The owner names the device. The name is required, and the field suggests the device's own name.
6. The Hub records the device, consumes the secret, and the sheet shows it with its environment line.

### A worker, by code

A worker has no camera, so it pairs with the same secret typed as a code. `lervo worker pair` on the worker creates its key and prints a code that expires in 5 minutes. In "Attach a worker", the owner enters the worker's name, its address, and the code. The Hub then checks [readiness](../hosts.md#readiness), and the sheet lists each requirement until all are ready.

### Failures

| Code               | Meaning                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| `pairing_expired`  | The secret is older than 5 minutes or was replaced. Nothing is recorded.                        |
| `pairing_reused`   | The secret was already consumed. Nothing is recorded, and the attempt is reported.              |
| `hub_key_mismatch` | The Hub's key does not match the fingerprint in the code. The device stops and records nothing. |
| `key_unavailable`  | The device could not create or store its key. Nothing is recorded on the Hub.                   |

## Path order

Each connection between a host and the Hub picks its path in this order:

1. **Tailscale,** when both ends are on one tailnet. The host asks its local Tailscale client for the Hub's tailnet address given in the path hints.
2. **Direct,** when the Hub is in the cloud and has a public address with a TLS certificate.
3. **The Lervo relay,** otherwise.

A host picks again on every reconnect. A host on the relay retries the better paths every 5 minutes and switches between messages when one works.

## The end-to-end channel

Every path carries the same channel: a Noise IK handshake between the host key and the pinned Hub key, then encrypted frames. Tailscale's WireGuard and the direct path's TLS add a second layer, but authority comes only from the host key. Network membership grants nothing.

The session-host protocol's frames run inside this channel unchanged, as its specification requires: "A later remote transport carries the same frames."

## The Lervo relay

- The relay forwards frames between a host and the Hub by a random routing ID. The routing ID is not the Hub ID, and the relay cannot derive one from the other.
- It sees the routing ID, connection times, and byte counts. It never sees content, names, or keys beyond public fingerprints. It keeps connection times and byte counts for 7 days and no content.
- An unavailable relay is a notice in the Hosts sheet. A host on the tailnet, and any host of a cloud Hub, keeps working.

## The phone PWA

The phone opens the same conversations from the Hub. It does four things:

- **View** conversations, including a turn as it streams.
- **Send** messages. A message sent while the Hub is unreachable waits on the phone and goes in order after reconnect.
- **Answer cards**: an agent's questions and the decisions it asks for.
- **Notifications**, through Web Push. The payload is encrypted for the device under the Web Push standard, so the push service sees only ciphertext and timing. It holds the conversation ID and one line, such as "Kian needs your answer".

The phone does not show the Hosts sheet, pair other devices, move the Hub, or open a terminal.

The Hub serves the PWA over Tailscale or the direct path. Over the relay, the app loads from Lervo's static origin, and the relay limit in ADR-0688 applies.
