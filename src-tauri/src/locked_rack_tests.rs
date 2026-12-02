//! The engine's rules, against the fake enclave: when the owner is asked,
//! how often, what a refusal leaves behind, and what never reaches the
//! Secure Enclave.

use super::fake::FakeEnclave;
use super::*;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

const SECRET: &[u8] = b"RAFF-13B-SENTINEL";

fn rack() -> (FakeEnclave, LockedRack<FakeEnclave>) {
    let fake = FakeEnclave::new();
    let here = fake.device_id();
    (fake.clone(), LockedRack::create(fake, here).unwrap())
}

fn shared_rack() -> (FakeEnclave, Arc<LockedRack<FakeEnclave>>) {
    let (fake, rack) = rack();
    (fake, Arc::new(rack))
}

#[test]
fn no_secure_enclave_hides_the_feature() {
    let fake = FakeEnclave::unavailable();
    let here = fake.device_id();
    assert_eq!(
        LockedRack::create(fake, here).err(),
        Some(Error::Unavailable)
    );
}

#[test]
fn sealing_never_asks_and_keeps_nothing_readable() {
    let (fake, rack) = rack();
    for mode in [Mode::Confirm, Mode::Silent] {
        let sealed = rack.seal(mode, SECRET).unwrap();
        assert_eq!(sealed.mode, mode);
        assert!(!sealed.data.windows(SECRET.len()).any(|w| w == SECRET));
    }
    assert!(fake.asked().is_empty());
}

#[test]
fn confirm_asks_once_and_the_session_opens_the_rest() {
    let (fake, rack) = rack();
    let a = rack.seal(Mode::Confirm, b"first").unwrap();
    let b = rack.seal(Mode::Confirm, b"second").unwrap();
    assert_eq!(rack.open(&a).unwrap().as_bytes(), b"first");
    assert_eq!(rack.open(&b).unwrap().as_bytes(), b"second");
    assert_eq!(rack.open(&a).unwrap().as_bytes(), b"first");
    assert_eq!(fake.asked(), vec![REASON_OPEN]);
    assert!(rack.session_open());
    assert_eq!(fake.unasked_dialogs(), 0);
}

#[test]
fn an_ended_session_asks_again() {
    let (fake, rack) = rack();
    let sealed = rack.seal(Mode::Confirm, SECRET).unwrap();
    rack.open(&sealed).unwrap();
    rack.end_session();
    assert!(!rack.session_open());
    rack.open(&sealed).unwrap();
    assert_eq!(fake.asked().len(), 2);
    assert_eq!(fake.unasked_dialogs(), 0);
}

/// ت١٢٩: one confirmation lasts until the screen locks or the Mac sleeps
/// (and, with them, another user switching in or a logout). A display that
/// sleeps without locking the screen does not end it.
#[test]
fn every_lock_event_reads_as_an_end_and_an_unknown_one_too() {
    assert_eq!(LockEvent::from_code(1), LockEvent::ScreenLocked);
    assert_eq!(LockEvent::from_code(2), LockEvent::Sleep);
    assert_eq!(LockEvent::from_code(3), LockEvent::UserSwitched);
    assert_eq!(LockEvent::from_code(4), LockEvent::LoggingOut);
    assert_eq!(LockEvent::from_code(42), LockEvent::ScreenLocked);
    let swift = include_str!("../swift/LockedRack.swift");
    assert!(
        !swift.contains("screensDidSleep"),
        "a display asleep is not a locked screen"
    );
}

#[test]
fn a_cancelled_confirmation_opens_nothing_and_keeps_no_session() {
    let (fake, rack) = rack();
    let sealed = rack.seal(Mode::Confirm, SECRET).unwrap();
    fake.answer_next(Err(Error::Cancelled));
    assert_eq!(rack.open(&sealed).err(), Some(Error::Cancelled));
    assert!(!rack.session_open());
    fake.answer_next(Err(Error::NotConfirmed));
    assert_eq!(rack.open(&sealed).err(), Some(Error::NotConfirmed));
    assert!(!rack.session_open());
    assert_eq!(rack.open(&sealed).unwrap().as_bytes(), SECRET);
    assert_eq!(fake.asked().len(), 3);
}

#[test]
fn silent_never_asks() {
    let (fake, rack) = rack();
    let sealed = rack.seal(Mode::Silent, SECRET).unwrap();
    for _ in 0..3 {
        assert_eq!(rack.open(&sealed).unwrap().as_bytes(), SECRET);
    }
    assert!(fake.asked().is_empty());
    assert!(!rack.session_open());
    assert_eq!(fake.unasked_dialogs(), 0);
}

/// ت١٢٩: dropping the protection takes its owner, not whoever finds the Mac
/// unlocked. An open session must not stand in for that confirmation.
#[test]
fn turning_off_asks_once_even_within_an_open_session() {
    let (fake, rack) = rack();
    let items = vec![
        rack.seal(Mode::Confirm, b"one").unwrap(),
        rack.seal(Mode::Confirm, b"two").unwrap(),
    ];
    rack.open(&items[0]).unwrap();
    assert!(rack.session_open());

    let moved = rack.reseal(&items, Mode::Silent).unwrap();
    assert_eq!(fake.asked(), vec![REASON_OPEN, REASON_TURN_OFF]);

    assert!(moved.iter().all(|s| s.mode == Mode::Silent));
    rack.end_session();
    assert_eq!(rack.open(&moved[0]).unwrap().as_bytes(), b"one");
    assert_eq!(rack.open(&moved[1]).unwrap().as_bytes(), b"two");
    assert_eq!(fake.asked().len(), 2, "silent items open without asking");
    assert_eq!(fake.unasked_dialogs(), 0);
}

#[test]
fn turning_off_with_nothing_locked_still_asks() {
    let (fake, rack) = rack();
    assert_eq!(rack.reseal(&[], Mode::Silent).unwrap(), vec![]);
    assert_eq!(fake.asked(), vec![REASON_TURN_OFF]);
}

#[test]
fn turning_off_cancelled_changes_nothing() {
    let (fake, rack) = rack();
    let items = vec![rack.seal(Mode::Confirm, SECRET).unwrap()];
    fake.answer_next(Err(Error::Cancelled));
    assert_eq!(rack.reseal(&items, Mode::Silent), Err(Error::Cancelled));
    assert_eq!(fake.asked(), vec![REASON_TURN_OFF]);
    // The caller still holds the original, still behind the owner.
    assert_eq!(rack.open(&items[0]).unwrap().as_bytes(), SECRET);
    assert_eq!(fake.asked().len(), 2);
}

#[test]
fn turning_on_never_asks_and_the_next_open_does() {
    let (fake, rack) = rack();
    let items = vec![
        rack.seal(Mode::Silent, b"one").unwrap(),
        rack.seal(Mode::Confirm, b"two").unwrap(),
    ];
    let moved = rack.reseal(&items, Mode::Confirm).unwrap();
    assert!(fake.asked().is_empty());
    assert!(moved.iter().all(|s| s.mode == Mode::Confirm));
    assert_eq!(
        moved[1], items[1],
        "an item already there is left as it was"
    );
    assert_eq!(rack.open(&moved[0]).unwrap().as_bytes(), b"one");
    assert_eq!(fake.asked(), vec![REASON_OPEN]);
}

#[test]
fn an_item_sealed_under_other_keys_is_refused_before_anyone_is_asked() {
    let (_, elsewhere) = rack();
    let (fake, rack) = rack();
    let foreign = elsewhere.seal(Mode::Confirm, SECRET).unwrap();
    fake.forget_calls();
    assert_eq!(rack.open(&foreign).err(), Some(Error::OtherDevice));
    assert_eq!(
        rack.reseal(&[foreign], Mode::Silent),
        Err(Error::OtherDevice)
    );
    assert!(fake.calls().is_empty(), "{:?}", fake.calls());
}

// What never reaches the Secure Enclave (the SEP panic, 2026-12-02).

#[test]
fn a_damaged_key_record_is_refused_before_the_bridge() {
    let (_, good) = rack();
    let sealed = good.seal(Mode::Silent, SECRET).unwrap();
    let locked = good.seal(Mode::Confirm, SECRET).unwrap();
    for (mode, at) in [(Mode::Silent, 0), (Mode::Silent, 40), (Mode::Confirm, 20)] {
        let mut keys = good.keys().clone();
        match mode {
            Mode::Confirm => keys.confirm.blob[at] ^= 0x01,
            Mode::Silent => keys.silent.blob[at] ^= 0x01,
        }
        let fake = FakeEnclave::new();
        let rack = LockedRack::new(fake.clone(), keys, fake.device_id());
        assert_eq!(rack.check(), Err(Error::Damaged));
        let item = if mode == Mode::Silent {
            &sealed
        } else {
            &locked
        };
        assert_eq!(rack.open(item).err(), Some(Error::Damaged));
        assert_eq!(rack.seal(mode, SECRET).err(), Some(Error::Damaged));
        assert_eq!(
            rack.reseal(std::slice::from_ref(item), Mode::Confirm),
            Err(Error::Damaged)
        );
        assert!(fake.calls().is_empty(), "{:?}", fake.calls());
        assert_eq!(fake.bad_blobs(), 0);
    }
}

#[test]
fn a_damaged_public_key_or_digest_is_refused_too() {
    let (_, good) = rack();
    let sealed = good.seal(Mode::Silent, SECRET).unwrap();
    let mut public = good.keys().clone();
    public.silent.public[63] ^= 0x01;
    let mut digest = good.keys().clone();
    digest.silent.digest[0] ^= 0x01;
    for keys in [public, digest] {
        let fake = FakeEnclave::new();
        let rack = LockedRack::new(fake.clone(), keys, fake.device_id());
        assert_eq!(rack.open(&sealed).err(), Some(Error::Damaged));
        assert!(fake.calls().is_empty(), "{:?}", fake.calls());
    }
}

#[test]
fn swapped_key_records_are_damaged_not_silent() {
    let (_, good) = rack();
    let keys = Keyring {
        confirm: good.keys().silent.clone(),
        silent: good.keys().confirm.clone(),
    };
    let fake = FakeEnclave::new();
    let rack = LockedRack::new(fake.clone(), keys, fake.device_id());
    assert_eq!(rack.check(), Err(Error::Damaged));
    assert_eq!(rack.seal(Mode::Confirm, SECRET).err(), Some(Error::Damaged));
    assert!(fake.calls().is_empty(), "{:?}", fake.calls());
}

#[test]
fn keys_from_another_mac_are_refused_before_the_bridge() {
    let (_, here) = rack();
    let sealed = here.seal(Mode::Silent, SECRET).unwrap();
    let locked = here.seal(Mode::Confirm, SECRET).unwrap();
    let there = FakeEnclave::another_mac();
    let restored = LockedRack::new(there.clone(), here.keys().clone(), there.device_id());
    assert_eq!(restored.check(), Err(Error::OtherDevice));
    assert_eq!(restored.open(&sealed).err(), Some(Error::OtherDevice));
    assert_eq!(restored.open(&locked).err(), Some(Error::OtherDevice));
    assert_eq!(
        restored.seal(Mode::Silent, SECRET).err(),
        Some(Error::OtherDevice)
    );
    assert_eq!(
        restored.reseal(&[locked], Mode::Silent),
        Err(Error::OtherDevice)
    );
    assert!(there.calls().is_empty(), "{:?}", there.calls());
    assert!(there.asked().is_empty());
    assert_eq!(there.bad_blobs(), 0);
    assert_eq!(here.check(), Ok(()));
}

#[test]
fn calls_into_the_secure_enclave_never_overlap() {
    let (fake, rack) = shared_rack();
    let items: Vec<Sealed> = (0..4u8)
        .map(|i| rack.seal(Mode::Silent, &[i; 16]).unwrap())
        .collect();
    fake.sep_takes(Duration::from_millis(20));
    let pastes: Vec<_> = items
        .into_iter()
        .map(|item| {
            let rack = Arc::clone(&rack);
            thread::spawn(move || rack.open(&item).map(|s| s.as_bytes().to_vec()))
        })
        .collect();
    for (i, paste) in pastes.into_iter().enumerate() {
        assert_eq!(paste.join().unwrap().unwrap(), vec![i as u8; 16]);
    }
    assert_eq!(fake.most_in_flight(), 1);
}

#[test]
fn damaged_sealed_bytes_say_so() {
    let (_, rack) = rack();
    let mut sealed = rack.seal(Mode::Silent, SECRET).unwrap();
    let last = sealed.data.len() - 2;
    sealed.data[last] ^= 0x01;
    assert_eq!(rack.open(&sealed).err(), Some(Error::Damaged));
}

#[test]
fn a_lock_while_the_dialog_is_up_closes_it_and_keeps_nothing() {
    let (fake, rack) = shared_rack();
    let sealed = rack.seal(Mode::Confirm, SECRET).unwrap();
    let locking = Arc::clone(&rack);
    fake.during_next_dialog(move || locking.end_session());
    assert_eq!(rack.open(&sealed).err(), Some(Error::Cancelled));
    assert_eq!(
        fake.closed_dialogs(),
        1,
        "the dialog left the screen with the lock"
    );
    assert!(!rack.session_open());
    rack.open(&sealed).unwrap();
    assert_eq!(fake.asked().len(), 2);
}

#[test]
fn a_lock_while_turning_off_closes_that_dialog_and_changes_nothing() {
    let (fake, rack) = shared_rack();
    let items = vec![rack.seal(Mode::Confirm, SECRET).unwrap()];
    let locking = Arc::clone(&rack);
    fake.during_next_dialog(move || locking.end_session());
    assert_eq!(rack.reseal(&items, Mode::Silent), Err(Error::Cancelled));
    assert_eq!(fake.closed_dialogs(), 1);
}

#[test]
fn a_session_the_system_ended_is_confirmed_once_more() {
    let (fake, rack) = rack();
    let sealed = rack.seal(Mode::Confirm, SECRET).unwrap();
    rack.open(&sealed).unwrap();
    fake.system_ends_sessions();
    assert_eq!(rack.open(&sealed).unwrap().as_bytes(), SECRET);
    assert_eq!(fake.asked().len(), 2);
    assert_eq!(fake.unasked_dialogs(), 0);
}

#[test]
fn a_fresh_confirmation_that_cannot_open_asks_only_once() {
    let (fake, rack) = rack();
    let sealed = rack.seal(Mode::Confirm, SECRET).unwrap();
    fake.gate_never_opens();
    assert_eq!(rack.open(&sealed).err(), Some(Error::NeedsConfirmation));
    assert_eq!(fake.asked().len(), 1);
}

#[test]
fn two_pastes_at_once_ask_once() {
    let (fake, rack) = shared_rack();
    let sealed = rack.seal(Mode::Confirm, SECRET).unwrap();
    fake.during_next_dialog(|| thread::sleep(Duration::from_millis(50)));
    let pastes: Vec<_> = (0..2)
        .map(|_| {
            let rack = Arc::clone(&rack);
            let sealed = sealed.clone();
            thread::spawn(move || rack.open(&sealed).map(|s| s.as_bytes().to_vec()))
        })
        .collect();
    for paste in pastes {
        assert_eq!(paste.join().unwrap().unwrap(), SECRET);
    }
    assert_eq!(fake.asked(), vec![REASON_OPEN]);
}

#[test]
fn a_secret_is_never_printed_and_wipes_to_zero() {
    let secret = Secret::new(SECRET.to_vec());
    assert_eq!(format!("{secret:?}"), "Secret(••••)");
    let mut bytes = SECRET.to_vec();
    wipe(&mut bytes);
    assert!(bytes.iter().all(|b| *b == 0));
}

#[test]
fn a_device_id_hashes_the_platform_uuid() {
    let a = DeviceId::from_platform_uuid("00000000-0000-0000-0000-000000000001");
    let b = DeviceId::from_platform_uuid("00000000-0000-0000-0000-000000000002");
    assert_ne!(a, b);
    assert_eq!(
        a,
        DeviceId::from_platform_uuid("00000000-0000-0000-0000-000000000001")
    );
    assert!(!a.0.windows(4).any(|w| w == b"0000"), "never the id itself");
}

#[test]
fn a_key_id_is_the_public_keys_first_bytes() {
    let here = DeviceId([0; 32]);
    let raw = |public: Vec<u8>| RawKey {
        blob: vec![],
        public,
    };
    let key = KeyPair::new(Mode::Silent, here, raw((1..=64).collect()));
    assert_eq!(key.id(), [1, 2, 3, 4, 5, 6, 7, 8]);
    let short = KeyPair::new(Mode::Silent, here, raw(vec![9, 9]));
    assert_eq!(short.id(), [9, 9, 0, 0, 0, 0, 0, 0]);
}

// After the independent review (2026-12-02).

/// A lock in the middle of a paste ends the session it was using: that
/// paste is cancelled, and no dialog goes up on the locked screen.
#[test]
fn a_lock_in_the_middle_of_a_paste_asks_nothing_on_the_locked_screen() {
    let (fake, rack) = shared_rack();
    let sealed = rack.seal(Mode::Confirm, SECRET).unwrap();
    rack.open(&sealed).unwrap();
    let locking = Arc::clone(&rack);
    fake.during_next_decrypt(move || locking.end_session());
    assert_eq!(rack.open(&sealed).err(), Some(Error::Cancelled));
    assert_eq!(fake.asked().len(), 1, "no dialog on the locked screen");
    assert!(!rack.session_open());
}

/// A lock that lands after the context is made but before its dialog
/// keeps the dialog off the screen, opening or turning the option off.
#[test]
fn a_lock_just_before_the_dialog_keeps_it_off_the_screen() {
    let (fake, rack) = shared_rack();
    let sealed = rack.seal(Mode::Confirm, SECRET).unwrap();
    let locking = Arc::clone(&rack);
    fake.during_next_context(move || locking.end_session());
    assert_eq!(rack.open(&sealed).err(), Some(Error::Cancelled));
    let locking = Arc::clone(&rack);
    fake.during_next_context(move || locking.end_session());
    assert_eq!(rack.reseal(&[sealed], Mode::Silent), Err(Error::Cancelled));
    assert!(fake.asked().is_empty(), "{:?}", fake.asked());
    assert!(!rack.session_open());
}

#[test]
fn a_record_without_a_whole_public_key_or_blob_is_damaged() {
    let here = DeviceId([7; 32]);
    let short = KeyPair::new(
        Mode::Silent,
        here,
        RawKey {
            blob: vec![1, 2, 3],
            public: vec![9; 2],
        },
    );
    assert_eq!(
        short.verify(Mode::Silent, &here).err(),
        Some(Error::Damaged)
    );
    let empty = KeyPair::new(
        Mode::Silent,
        here,
        RawKey {
            blob: vec![],
            public: vec![9; 64],
        },
    );
    assert_eq!(
        empty.verify(Mode::Silent, &here).err(),
        Some(Error::Damaged)
    );
}

#[test]
fn a_key_record_never_prints_its_bytes() {
    let (_, rack) = rack();
    let shown = format!("{:?}", rack.keys());
    assert!(!shown.contains('['), "{shown}");
}

/// A lock while turning the option off stops it before it finishes: the
/// caller keeps every item behind its owner (second review, 2026-12-02).
#[test]
fn a_lock_while_turning_off_stops_the_reseal() {
    let (fake, rack) = shared_rack();
    let items = vec![
        rack.seal(Mode::Confirm, b"one").unwrap(),
        rack.seal(Mode::Confirm, b"two").unwrap(),
    ];
    let locking = Arc::clone(&rack);
    fake.during_next_decrypt(move || locking.end_session());
    assert_eq!(rack.reseal(&items, Mode::Silent), Err(Error::Cancelled));
    assert_eq!(fake.asked(), vec![REASON_TURN_OFF]);
}
