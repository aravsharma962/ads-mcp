"""Token key rotation. Chalane ka: python tests/test_crypto_rotation.py"""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from cryptography.fernet import Fernet  # noqa: E402

import crypto  # noqa: E402

K1 = Fernet.generate_key().decode()
K2 = Fernet.generate_key().decode()
K3 = Fernet.generate_key().decode()


def setenv(primary, old=None):
    if primary is None:
        os.environ.pop("TOKEN_ENC_KEY", None)
    else:
        os.environ["TOKEN_ENC_KEY"] = primary
    if old is None:
        os.environ.pop("TOKEN_ENC_KEY_OLD", None)
    else:
        os.environ["TOKEN_ENC_KEY_OLD"] = old


def raises(fn, text=None):
    try:
        fn()
    except crypto.CryptoError as e:
        assert text is None or text in str(e), str(e)
        return str(e)
    raise AssertionError("CryptoError expected")


# 1. single key: purana behaviour same
setenv(K1)
t1 = crypto.encrypt("SECRET_TOKEN_1")
assert crypto.decrypt(t1) == "SECRET_TOKEN_1"

# 2. rotate keys: purana token nayi primary + old key se decrypt hota hai
setenv(K2, K1)
assert crypto.decrypt(t1) == "SECRET_TOKEN_1"

# 3. naya token primary (K2) se bana: sirf K2 se khulta hai, K1 se nahi
t2 = crypto.encrypt("SECRET_TOKEN_2")
assert Fernet(K2.encode()).decrypt(t2.encode()) == b"SECRET_TOKEN_2"
setenv(K1)
raises(lambda: crypto.decrypt(t2))

# 4. rotate(): purana token ab primary se encrypt hota hai, old key hatane ke baad bhi khulta hai
setenv(K2, K1)
t1r = crypto.rotate(t1)
assert t1r != t1
setenv(K2)  # old key hata di
assert crypto.decrypt(t1r) == "SECRET_TOKEN_1"
raises(lambda: crypto.decrypt(t1))  # unrotated token ab nahi khulta

# 5. multiple old keys, spaces ke saath
t3 = Fernet(K3.encode()).encrypt(b"OLD3").decode()
setenv(K2, f" {K1} , {K3} ")
assert crypto.decrypt(t3) == "OLD3"
assert crypto.decrypt(t1) == "SECRET_TOKEN_1"

# 6. kharab token / kharab data
raises(lambda: crypto.decrypt("not-a-token"), "decrypt nahi hua")
raises(lambda: crypto.rotate("not-a-token"), "rotate nahi hua")

# 7. key missing: pehle jaisa error
setenv(None)
raises(lambda: crypto.encrypt("x"), "TOKEN_ENC_KEY set nahi hai")
raises(lambda: crypto.decrypt(t1), "TOKEN_ENC_KEY set nahi hai")

# 8. galat key format: error mein key ki value nahi aati
setenv("BAD_KEY_VALUE_SHOULD_NOT_LEAK")
msg = raises(lambda: crypto.encrypt("x"), "sahi Fernet key nahi hai")
assert "BAD_KEY_VALUE_SHOULD_NOT_LEAK" not in msg
setenv(K1, "OLD_BAD_VALUE_NO_LEAK")
msg = raises(lambda: crypto.decrypt(t1), "TOKEN_ENC_KEY_OLD #1")
assert "OLD_BAD_VALUE_NO_LEAK" not in msg

print("ALL TESTS PASSED")
