// رفّ (Raff) — the locked rack's bridge to CryptoKit (phase 13b, ت١٢٨).
//
// A C ABI over Secure Enclave keys and LocalAuthentication. build.rs compiles
// this file into a static library (swiftc -emit-library -static) and links it
// into raff with the OS's own Swift runtime: no crate, no keychain item. A
// key's wrapped blob goes back to Rust, which keeps it in a file; the blob is
// useless on any other Mac, because only this Mac's Secure Enclave opens it.
//
// What every function here keeps:
// - Status codes are the LR_* values below; src/locked_rack_bridge.rs mirrors them.
// - On failure `err`, when not NULL, receives a malloc'ed UTF-8 message for
//   diagnostics. It never holds a secret. Free it with lr_free.
// - Buffers returned through out/outLen are malloc'ed and freed with lr_free,
//   except lr_decrypt's plaintext, freed with lr_free_secret, which wipes it.
// - Only lr_context_evaluate puts a dialog in front of the owner, and it
//   refuses the main thread, where waiting for the owner would freeze raff.

import AppKit
import CryptoKit
import Foundation
import IOKit
import LocalAuthentication
import Security

let LR_OK: Int32 = 0
/// The owner, raff or the system dismissed the confirmation.
let LR_CANCELLED: Int32 = 1
/// The key needs the owner and this context may not ask.
let LR_NOT_INTERACTIVE: Int32 = 2
/// The owner could not be confirmed.
let LR_AUTH_FAILED: Int32 = 3
/// The Secure Enclave would not take a wrapped key that raff had already
/// checked (its digest and its Mac). Raff cannot tell why; it is not
/// "another Mac", which raff decides on its own evidence.
let LR_KEY_UNUSABLE: Int32 = 4
/// The sealed bytes do not open under this key.
let LR_SEALED_DAMAGED: Int32 = 5
/// No Secure Enclave, or no way to confirm the owner (no login password).
let LR_UNAVAILABLE: Int32 = 6
/// lr_context_evaluate was called on the main thread.
let LR_MAIN_THREAD: Int32 = 7
/// The context was invalidated, by raff or by the system.
let LR_CONTEXT_INVALID: Int32 = 8
let LR_OTHER: Int32 = 99

public typealias LRErr = UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
public typealias LROut = UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>
public typealias LRLen = UnsafeMutablePointer<Int>

private func report(_ err: LRErr, _ message: String) {
    err?.pointee = strdup(message)
}

/// The status an error about the owner stands for, or nil when it is not one.
private func authStatus(_ ns: NSError) -> Int32? {
    if ns.domain == NSOSStatusErrorDomain {
        switch ns.code {
        case Int(errSecUserCanceled): return LR_CANCELLED
        case Int(errSecInteractionNotAllowed): return LR_NOT_INTERACTIVE
        case Int(errSecAuthFailed): return LR_AUTH_FAILED
        default: return nil
        }
    }
    guard ns.domain == LAErrorDomain else { return nil }
    switch LAError.Code(rawValue: ns.code) {
    case .userCancel?, .appCancel?, .systemCancel?, .userFallback?: return LR_CANCELLED
    case .notInteractive?: return LR_NOT_INTERACTIVE
    case .authenticationFailed?: return LR_AUTH_FAILED
    case .invalidContext?: return LR_CONTEXT_INVALID
    case .passcodeNotSet?: return LR_UNAVAILABLE
    default: return nil
    }
}

/// `stage` is the status for an error that is not about the owner: which step
/// failed says more than CryptoKit's codes, which differ from release to release.
private func failure(_ e: Error, _ stage: Int32, _ err: LRErr) -> Int32 {
    let ns = e as NSError
    report(err, "\(ns.domain) \(ns.code): \(ns.localizedDescription)")
    return authStatus(ns) ?? stage
}

private func give(_ d: Data, _ out: LROut, _ outLen: LRLen) -> Bool {
    guard let raw = malloc(max(d.count, 1)) else { return false }
    let buf = raw.assumingMemoryBound(to: UInt8.self)
    d.copyBytes(to: buf, count: d.count)
    out.pointee = buf
    outLen.pointee = d.count
    return true
}

private func bytes(_ p: UnsafePointer<UInt8>, _ n: Int) -> Data { Data(bytes: p, count: n) }

private func context(_ p: UnsafeMutableRawPointer) -> LAContext {
    Unmanaged<LAContext>.fromOpaque(p).takeUnretainedValue()
}

private func derive(_ s: SharedSecret, eph: Data, rcpt: Data) -> SymmetricKey {
    s.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("raff-locked-rack".utf8),
                              sharedInfo: eph + rcpt, outputByteCount: 32)
}

/// Whether this Mac can hold a locked rack: a Secure Enclave (Apple silicon or
/// T2) and a way to confirm its owner. When it cannot, the feature is hidden.
@_cdecl("lr_available")
public func lr_available() -> Bool {
    SecureEnclave.isAvailable && LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
}

@_cdecl("lr_free")
public func lr_free(_ p: UnsafeMutableRawPointer?) { free(p) }

@_cdecl("lr_free_secret")
public func lr_free_secret(_ p: UnsafeMutableRawPointer?, _ n: Int) {
    if let p, n > 0 { _ = memset_s(p, n, 0, n) }
    free(p)
}

/// confirm == true: every use of the private key needs the owner (Touch ID,
/// the login password or an Apple Watch). confirm == false: still bound to
/// this Mac's Secure Enclave, but it opens silently («اطلب التأكيد قبل الفتح» off).
/// Creating either key never asks the owner.
@_cdecl("lr_create_key")
public func lr_create_key(_ confirm: Bool, _ blob: LROut, _ blobLen: LRLen,
                          _ pub: LROut, _ pubLen: LRLen, _ err: LRErr) -> Int32 {
    var flags: SecAccessControlCreateFlags = [.privateKeyUsage]
    if confirm { flags.insert(.userPresence) }
    var acError: Unmanaged<CFError>?
    guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                   flags, &acError) else {
        let e = acError?.takeRetainedValue()
        report(err, "SecAccessControlCreateWithFlags: \(e.map { String(describing: $0) } ?? "nil")")
        return LR_OTHER
    }
    do {
        let k = try SecureEnclave.P256.KeyAgreement.PrivateKey(compactRepresentable: false, accessControl: ac)
        guard give(k.dataRepresentation, blob, blobLen) else { report(err, "malloc"); return LR_OTHER }
        guard give(k.publicKey.rawRepresentation, pub, pubLen) else {
            free(blob.pointee); blob.pointee = nil
            report(err, "malloc"); return LR_OTHER
        }
        return LR_OK
    } catch { return failure(error, LR_UNAVAILABLE, err) }
}

/// This Mac's IOPlatformUUID, which raff hashes into the device id it keeps
/// beside each key record. IOKit only: nothing here reaches the Secure Enclave.
@_cdecl("lr_platform_uuid")
public func lr_platform_uuid(_ out: LROut, _ outLen: LRLen, _ err: LRErr) -> Int32 {
    let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
    guard service != 0 else { report(err, "no IOPlatformExpertDevice"); return LR_OTHER }
    defer { IOObjectRelease(service) }
    let property = IORegistryEntryCreateCFProperty(service, "IOPlatformUUID" as CFString, kCFAllocatorDefault, 0)
    guard let uuid = property?.takeRetainedValue() as? String, !uuid.isEmpty else {
        report(err, "no IOPlatformUUID"); return LR_OTHER
    }
    guard give(Data(uuid.utf8), out, outLen) else { report(err, "malloc"); return LR_OTHER }
    return LR_OK
}

/// ECIES with the public key alone, so locking a rack or adding to a locked
/// rack never asks the owner. Output: the 64-byte ephemeral public key, then
/// the AES-GCM combined box (nonce ‖ ciphertext ‖ tag).
@_cdecl("lr_encrypt")
public func lr_encrypt(_ pub: UnsafePointer<UInt8>, _ pubLen: Int, _ pt: UnsafePointer<UInt8>, _ ptLen: Int,
                       _ out: LROut, _ outLen: LRLen, _ err: LRErr) -> Int32 {
    var plain = bytes(pt, ptLen)
    defer { plain.resetBytes(in: 0..<plain.count) }
    do {
        let rcpt = try P256.KeyAgreement.PublicKey(rawRepresentation: bytes(pub, pubLen))
        let eph = P256.KeyAgreement.PrivateKey()
        let key = derive(try eph.sharedSecretFromKeyAgreement(with: rcpt),
                         eph: eph.publicKey.rawRepresentation, rcpt: rcpt.rawRepresentation)
        guard let combined = try AES.GCM.seal(plain, using: key).combined else {
            report(err, "AES.GCM.seal gave no combined box"); return LR_OTHER
        }
        guard give(eph.publicKey.rawRepresentation + combined, out, outLen) else {
            report(err, "malloc"); return LR_OTHER
        }
        return LR_OK
    } catch { return failure(error, LR_OTHER, err) }
}

/// ctx comes from lr_context_new. A key that needs the owner opens only with a
/// context the owner confirmed (lr_context_evaluate); with a context that may
/// not ask, it fails with LR_NOT_INTERACTIVE and shows nothing.
///
/// The blob must be one raff checked first (its SHA-256 and the Mac it was
/// made on): the Secure Enclave accepted a blob with a byte flipped, and
/// malformed ones panicked it (2026-12-02). `pub` is the public key raff kept
/// when the key was made. A key built from a blob is never asked for its own:
/// CryptoKit answers a malformed one with a `try!` no caller can catch.
@_cdecl("lr_decrypt")
public func lr_decrypt(_ blob: UnsafePointer<UInt8>, _ blobLen: Int,
                       _ pub: UnsafePointer<UInt8>, _ pubLen: Int,
                       _ ct: UnsafePointer<UInt8>, _ ctLen: Int,
                       _ ctx: UnsafeMutableRawPointer, _ out: LROut, _ outLen: LRLen, _ err: LRErr) -> Int32 {
    let kept = bytes(pub, pubLen)
    // P-256 raw: x ‖ y. Anything else is not a key raff made.
    guard kept.count == 64 else { report(err, "kept public key is not 64 bytes"); return LR_KEY_UNUSABLE }
    // An invalidated context goes no further: past here CryptoKit answers it
    // with "CryptoTokenKit -2" (native run, 2026-12-02), which says nothing.
    // canEvaluatePolicy tells it apart (-10) without the Secure Enclave.
    var why: NSError?
    if !context(ctx).canEvaluatePolicy(.deviceOwnerAuthentication, error: &why),
       why?.domain == LAErrorDomain, why?.code == LAError.Code.invalidContext.rawValue {
        report(err, "the context was invalidated")
        return LR_CONTEXT_INVALID
    }
    let key: SecureEnclave.P256.KeyAgreement.PrivateKey
    do {
        key = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: bytes(blob, blobLen),
                                                              authenticationContext: context(ctx))
    } catch { return failure(error, LR_KEY_UNUSABLE, err) }
    let all = bytes(ct, ctLen)
    // 64 (ephemeral key) + 12 (nonce) + 16 (tag): even an empty secret is longer.
    guard all.count >= 64 + 12 + 16 else { report(err, "sealed data too short"); return LR_SEALED_DAMAGED }
    let ephRaw = Data(all.prefix(64))
    let eph: P256.KeyAgreement.PublicKey
    do { eph = try P256.KeyAgreement.PublicKey(rawRepresentation: ephRaw) }
    catch { return failure(error, LR_SEALED_DAMAGED, err) }
    let shared: SharedSecret
    // An unknown refusal here is LR_OTHER, with its message: raff cannot
    // tell what it means, and must not call it "another Mac".
    do { shared = try key.sharedSecretFromKeyAgreement(with: eph) }
    catch { return failure(error, LR_OTHER, err) }
    do {
        let sealed = try AES.GCM.SealedBox(combined: all.dropFirst(64))
        var plain = try AES.GCM.open(sealed, using: derive(shared, eph: ephRaw, rcpt: kept))
        defer { plain.resetBytes(in: 0..<plain.count) }
        guard give(plain, out, outLen) else { report(err, "malloc"); return LR_OTHER }
        return LR_OK
    } catch { return failure(error, LR_SEALED_DAMAGED, err) }
}

/// interactive == false: a context that fails instead of asking.
@_cdecl("lr_context_new")
public func lr_context_new(_ interactive: Bool) -> UnsafeMutableRawPointer {
    let c = LAContext()
    c.interactionNotAllowed = !interactive
    return Unmanaged.passRetained(c).toOpaque()
}

@_cdecl("lr_context_retain")
public func lr_context_retain(_ ctx: UnsafeMutableRawPointer) {
    _ = Unmanaged<LAContext>.fromOpaque(ctx).retain()
}

@_cdecl("lr_context_release")
public func lr_context_release(_ ctx: UnsafeMutableRawPointer) {
    Unmanaged<LAContext>.fromOpaque(ctx).release()
}

/// After this the context opens nothing, and asking with it fails.
@_cdecl("lr_context_invalidate")
public func lr_context_invalidate(_ ctx: UnsafeMutableRawPointer) {
    context(ctx).invalidate()
}

private final class Outcome: @unchecked Sendable {
    var ok = false
    var error: Error?
}

/// Asks the owner, Touch ID first and the login password or an Apple Watch
/// otherwise, and blocks until they answer. The system's dialog reads
/// "raff is trying to <reason>". Never on the main thread.
@_cdecl("lr_context_evaluate")
public func lr_context_evaluate(_ ctx: UnsafeMutableRawPointer, _ reason: UnsafePointer<CChar>,
                                _ err: LRErr) -> Int32 {
    if Thread.isMainThread {
        report(err, "lr_context_evaluate on the main thread")
        return LR_MAIN_THREAD
    }
    let c = context(ctx)
    var why: NSError?
    guard c.canEvaluatePolicy(.deviceOwnerAuthentication, error: &why) else {
        let e = why ?? NSError(domain: LAErrorDomain, code: LAError.Code.passcodeNotSet.rawValue)
        return failure(e, LR_UNAVAILABLE, err)
    }
    let done = DispatchSemaphore(value: 0)
    let outcome = Outcome()
    c.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: String(cString: reason)) { ok, error in
        outcome.ok = ok
        outcome.error = error
        done.signal()
    }
    done.wait()
    if outcome.ok { return LR_OK }
    let e = outcome.error ?? NSError(domain: LAErrorDomain, code: LAError.Code.authenticationFailed.rawValue)
    return failure(e, LR_AUTH_FAILED, err)
}

public typealias LRLockCallback = @convention(c) (Int32) -> Void

/// Ends the open session (ت١٢٩): 1 screen locked, 2 Mac going to sleep,
/// 3 another user switched in, 4 logging out or shutting down. A display
/// that sleeps without locking the screen is not one of them: when it does
/// lock, the screen-locked notice comes too.
private final class LockWatcher: NSObject {
    let callback: LRLockCallback
    init(_ callback: @escaping LRLockCallback) { self.callback = callback }
    @objc func screenLocked(_ n: Notification) { callback(1) }
    @objc func willSleep(_ n: Notification) { callback(2) }
    @objc func sessionDidResignActive(_ n: Notification) { callback(3) }
    @objc func willPowerOff(_ n: Notification) { callback(4) }
}

private let watchLock = NSLock()
// Notification centers do not retain an observer; this does, for raff's
// life. Read and written under watchLock only.
private var watcher: LockWatcher?

/// Calls `callback` (on the main thread) whenever the session should end.
/// Once per process; a second call changes nothing. Needs the main run loop,
/// which raff runs.
@_cdecl("lr_watch_lock")
public func lr_watch_lock(_ callback: @escaping LRLockCallback) -> Int32 {
    watchLock.lock()
    defer { watchLock.unlock() }
    if watcher != nil { return LR_OK }
    let w = LockWatcher(callback)
    // The only signal for a locked screen that reaches a self-signed app
    // (spike, 2026-12-02). deliverImmediately: raff is rarely the active app,
    // and a suspended center would hold the notice until it is.
    DistributedNotificationCenter.default().addObserver(
        w, selector: #selector(LockWatcher.screenLocked(_:)),
        name: NSNotification.Name("com.apple.screenIsLocked"), object: nil,
        suspensionBehavior: .deliverImmediately)
    let ws = NSWorkspace.shared.notificationCenter
    ws.addObserver(w, selector: #selector(LockWatcher.willSleep(_:)),
                   name: NSWorkspace.willSleepNotification, object: nil)
    ws.addObserver(w, selector: #selector(LockWatcher.sessionDidResignActive(_:)),
                   name: NSWorkspace.sessionDidResignActiveNotification, object: nil)
    ws.addObserver(w, selector: #selector(LockWatcher.willPowerOff(_:)),
                   name: NSWorkspace.willPowerOffNotification, object: nil)
    watcher = w
    return LR_OK
}
