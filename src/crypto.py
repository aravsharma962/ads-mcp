"""Tokens ko encrypt/decrypt karna (Fernet). Keys sirf environment mein rehti hain.

TOKEN_ENC_KEY      : primary key. Encrypt hamesha isi se hota hai.
TOKEN_ENC_KEY_OLD  : (optional) purani keys, comma-separated. Sirf decrypt ke liye.
Key badalne ka tareeka: nayi key ko TOKEN_ENC_KEY banao, purani ko TOKEN_ENC_KEY_OLD
mein daalo, rotate() se saare tokens dobara encrypt karo, phir purani key hata do.
Key ki value kabhi log ya error message mein nahi jaati.
"""
import os

from cryptography.fernet import Fernet, InvalidToken, MultiFernet


class CryptoError(Exception):
    pass


def _one(key: str, label: str) -> Fernet:
    try:
        return Fernet(key.strip().encode())
    except Exception:
        raise CryptoError(f"{label} sahi Fernet key nahi hai") from None


def _fernets() -> list[Fernet]:
    key = os.environ.get("TOKEN_ENC_KEY")
    if not key:
        raise CryptoError("TOKEN_ENC_KEY set nahi hai")
    out = [_one(key, "TOKEN_ENC_KEY")]
    old = os.environ.get("TOKEN_ENC_KEY_OLD", "")
    for i, k in enumerate(p for p in old.split(",") if p.strip()):
        out.append(_one(k, f"TOKEN_ENC_KEY_OLD #{i + 1}"))
    return out


def _fernet() -> Fernet:
    """Primary key (encrypt ke liye). Purana naam, API same."""
    return _fernets()[0]


def encrypt(text: str) -> str:
    return _fernet().encrypt(text.encode()).decode()


def decrypt(blob: str) -> str:
    try:
        return MultiFernet(_fernets()).decrypt(blob.encode()).decode()
    except InvalidToken as e:
        raise CryptoError("Token decrypt nahi hua (key badal gayi ya data kharab)") from e


def rotate(blob: str) -> str:
    """Kisi bhi (purani ya nayi) key ke token ko primary key se dobara encrypt karo."""
    try:
        return MultiFernet(_fernets()).rotate(blob.encode()).decode()
    except InvalidToken as e:
        raise CryptoError("Token rotate nahi hua (key badal gayi ya data kharab)") from e
