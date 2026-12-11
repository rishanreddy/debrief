"""The certificate a headset accepts once, and the rules for pairing with a short code."""

import ipaddress
import socket
import sys
import threading
import time
from datetime import UTC, datetime, timedelta

import pytest
from cryptography import x509
from cryptography.x509.oid import ExtendedKeyUsageOID

from backend.app.services import headset_tls
from backend.app.services.headset import Headset, PairingRefused, device_name, free_port

QUEST_2 = (
    "Mozilla/5.0 (X11; Linux x86_64; Quest 2) AppleWebKit/537.36 (KHTML, like Gecko) "
    "OculusBrowser/41.0 Chrome/130.0 VR Safari/537.36"
)


def addresses_of(path) -> set[str]:
    certificate = x509.load_pem_x509_certificate(path.read_bytes())
    names = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    return {str(value) for value in names.get_values_for_type(x509.IPAddress)}


def test_the_certificate_names_every_address_and_keeps_its_key_private(tmp_path):
    cert, key, fingerprint = headset_tls.ensure_certificate(tmp_path, ["192.168.1.20"])
    certificate = x509.load_pem_x509_certificate(cert.read_bytes())
    names = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    assert addresses_of(cert) == {"127.0.0.1", "192.168.1.20"}
    assert names.get_values_for_type(x509.DNSName) == ["localhost"]
    usage = certificate.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    assert ExtendedKeyUsageOID.SERVER_AUTH in usage
    assert certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca is False
    assert headset_tls.fingerprint(certificate) == fingerprint
    assert certificate.not_valid_after_utc - datetime.now(UTC) > timedelta(days=300)
    if sys.platform != "win32":
        assert key.stat().st_mode & 0o077 == 0


def test_the_certificate_is_reused_until_a_new_address_or_expiry(tmp_path, monkeypatch):
    first = headset_tls.ensure_certificate(tmp_path, ["192.168.1.20"])
    assert headset_tls.ensure_certificate(tmp_path, ["192.168.1.20"])[2] == first[2]
    assert headset_tls.ensure_certificate(tmp_path, [])[2] == first[2]
    moved = headset_tls.ensure_certificate(tmp_path, ["10.0.0.7"])
    assert moved[2] != first[2]
    assert "10.0.0.7" in addresses_of(moved[0])
    monkeypatch.setattr(headset_tls, "RENEW_BEFORE_DAYS", 400)
    assert headset_tls.ensure_certificate(tmp_path, ["10.0.0.7"])[2] != moved[2]


def test_a_damaged_certificate_is_replaced_instead_of_blocking_startup(tmp_path):
    cert, _key, first = headset_tls.ensure_certificate(tmp_path, [])
    cert.write_text("not a certificate")
    assert headset_tls.ensure_certificate(tmp_path, [])[2] != first


def test_only_private_network_addresses_are_offered():
    for value in headset_tls.lan_addresses():
        address = ipaddress.ip_address(value)
        assert address.is_private and not address.is_loopback and not address.is_link_local


def test_a_slow_name_lookup_does_not_hold_up_headset_access(monkeypatch):
    released = threading.Event()

    def stuck(*_args, **_kwargs):
        released.wait(5)
        raise OSError("no answer")

    monkeypatch.setattr(headset_tls.socket, "getaddrinfo", stuck)
    started = time.monotonic()
    try:
        headset_tls.lan_addresses()
        assert time.monotonic() - started < 2
    finally:
        released.set()


@pytest.fixture
def headset(tmp_path):
    return Headset(lambda *_: None, tmp_path, host="127.0.0.1", port=0)


def code_of(headset: Headset) -> str:
    assert headset._code is not None
    return headset._code[0]


def wrong(code: str) -> str:
    return "000000" if code != "000000" else "111111"


def test_the_right_code_pairs_once_and_the_secret_is_never_stored(headset, tmp_path):
    headset.new_code()
    code = code_of(headset)
    cookie = headset.pair(code, QUEST_2)
    assert headset.authenticate(cookie) == {"id": cookie.split(".")[0], "name": "Meta Quest 2"}
    secret = cookie.split(".", 1)[1]
    saved = (tmp_path / "headset.json").read_text()
    assert secret not in saved and "secret_sha256" in saved
    with pytest.raises(PairingRefused, match="new code"):
        headset.pair(code, QUEST_2)


def test_a_wrong_secret_or_identity_is_not_a_pairing(headset):
    headset.new_code()
    cookie = headset.pair(code_of(headset), QUEST_2)
    identity, secret = cookie.split(".", 1)
    assert headset.authenticate(f"{identity}.{secret}x") is None
    # Change the last character to a different one. A fixed "0" matched one identity in sixteen.
    other = "1" if identity.endswith("0") else "0"
    assert headset.authenticate(f"{identity[:-1]}{other}.{secret}") is None
    assert headset.authenticate(secret) is None
    assert headset.authenticate(None) is None


def test_wrong_codes_close_pairing_until_a_new_code_is_made(headset):
    headset.new_code()
    code = code_of(headset)
    for left in (4, 3, 2, 1):
        with pytest.raises(PairingRefused, match=f"{left} tr"):
            headset.pair(wrong(code), "")
    with pytest.raises(PairingRefused, match="Too many"):
        headset.pair(wrong(code), "")
    with pytest.raises(PairingRefused, match="new code"):
        headset.pair(code, "")
    headset.new_code()
    assert headset.pair(code_of(headset), "")


def test_a_code_expires_and_pairing_needs_a_code_first(headset):
    with pytest.raises(PairingRefused, match="new code"):
        headset.pair("123456", "")
    headset.new_code()
    headset._code = (code_of(headset), headset._code[1] - 301)
    with pytest.raises(PairingRefused, match="new code"):
        headset.pair(headset._code[0], "")


def test_pairing_survives_a_restart_and_can_be_removed(headset, tmp_path):
    headset.new_code()
    cookie = headset.pair(code_of(headset), QUEST_2)
    again = Headset(lambda *_: None, tmp_path, host="127.0.0.1", port=0)
    device = again.authenticate(cookie)
    assert device is not None
    assert again.revoke(device["id"]) is True
    assert again.authenticate(cookie) is None
    assert again.revoke(device["id"]) is False
    assert Headset(lambda *_: None, tmp_path, host="127.0.0.1", port=0).authenticate(cookie) is None


def test_old_pairings_expire_and_only_five_are_kept(headset):
    cookies = []
    for _ in range(6):
        headset.new_code()
        cookies.append(headset.pair(code_of(headset), ""))
    assert headset.authenticate(cookies[0]) is None
    assert all(headset.authenticate(cookie) for cookie in cookies[1:])
    headset._devices[0]["paired_at"] = (datetime.now(UTC) - timedelta(days=31)).isoformat()
    assert headset.authenticate(cookies[-1]) is None


def test_the_headset_is_named_from_its_browser():
    assert device_name(QUEST_2) == "Meta Quest 2"
    assert device_name("Mozilla/5.0 (Linux; Quest 3) OculusBrowser/40") == "Meta Quest 3"
    assert device_name("Mozilla/5.0 OculusBrowser/12.0") == "Meta Quest"
    assert device_name("Mozilla/5.0 Chrome/130") == "Browser"


def test_a_busy_port_moves_to_the_next_one():
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        port = taken.getsockname()[1]
        assert free_port("127.0.0.1", port) != port
    assert free_port("127.0.0.1", 0) == 0
