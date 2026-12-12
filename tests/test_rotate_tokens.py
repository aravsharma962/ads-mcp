"""scripts/rotate_tokens.py. Chalane ka: python tests/test_rotate_tokens.py"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "scripts"))
from cryptography.fernet import Fernet, InvalidToken  # noqa: E402

import crypto  # noqa: E402
from rotate_tokens import rotate_all  # noqa: E402
from store import InMemoryStore  # noqa: E402

OLD, NEW = Fernet.generate_key().decode(), Fernet.generate_key().decode()
os.environ["TOKEN_ENC_KEY"] = OLD
os.environ.pop("TOKEN_ENC_KEY_OLD", None)

s = InMemoryStore()
a, b = s.create_tenant("A"), s.create_tenant("B")
s.add_connection(a.id, "meta", "act_1", "TOKEN-ONE")
s.add_connection(a.id, "meta", "act_2", "TOKEN-TWO")
s.add_connection(b.id, "meta", "act_3", "TOKEN-THREE")

# rotation ke baad: nayi key primary, purani sirf decrypt ke liye
os.environ["TOKEN_ENC_KEY"] = NEW
os.environ["TOKEN_ENC_KEY_OLD"] = OLD
before = [c["token_enc"] for c in s.conns]

# 1. dry run kuch nahi badalta
r = rotate_all(s, apply=False)
assert r == {"tenants": 2, "connections": 3, "readable": 3, "rotated": 0, "failed": 0}, r
assert [c["token_enc"] for c in s.conns] == before

# 2. apply: sab dobara encrypt, tokens wahi
r = rotate_all(s, apply=True)
assert r["rotated"] == 3 and r["failed"] == 0, r
assert s.get_token(a.id, "meta", "act_1") == "TOKEN-ONE"
assert s.get_token(b.id, "meta", "act_3") == "TOKEN-THREE"

# 3. ab purani key hata do: tab bhi sab padhe jaate hain
os.environ.pop("TOKEN_ENC_KEY_OLD")
assert s.get_token(a.id, "meta", "act_2") == "TOKEN-TWO"
for c in s.conns:
    try:
        Fernet(OLD.encode()).decrypt(c["token_enc"].encode())
        raise AssertionError("purani key se abhi bhi khulta hai")
    except InvalidToken:
        pass

# 4. galat/gayab key: failed ginta hai, token ya key print nahi hoti
os.environ["TOKEN_ENC_KEY"] = Fernet.generate_key().decode()
r = rotate_all(s, apply=True)
assert r["failed"] == 3 and r["rotated"] == 0, r
assert "TOKEN-" not in str(r)

print("ALL TESTS PASSED")
