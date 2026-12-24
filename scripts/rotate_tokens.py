"""Saare saved Meta aur Google tokens ko NAYI TOKEN_ENC_KEY se dobara encrypt karta hai.

Pehle: nayi key TOKEN_ENC_KEY mein, purani key TOKEN_ENC_KEY_OLD mein rakho (.env ya environment).
  python scripts/rotate_tokens.py            # sirf check: kitne tokens padhe ja sakte hain (kuch likhta nahi)
  python scripts/rotate_tokens.py --apply    # sach mein dobara encrypt karke save karta hai
Token ya key ki value kabhi print nahi hoti. Sab theek hone ke baad TOKEN_ENC_KEY_OLD hata do.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))


def rotate_all(store, apply: bool) -> dict:
    out = {"tenants": 0, "connections": 0, "readable": 0, "rotated": 0, "failed": 0}
    for t in store.list_tenants():
        out["tenants"] += 1
        for c in store.list_connections(t["id"]):
            out["connections"] += 1
            try:
                token = store.get_token(t["id"], c["platform"], c["external_id"])
                if token is None:
                    raise ValueError("missing")
                out["readable"] += 1
                if apply:
                    store.add_connection(t["id"], c["platform"], c["external_id"], token)
                    out["rotated"] += 1
            except Exception:        # message mein token/key kabhi nahi aata
                out["failed"] += 1
        try:
            google = store.get_google_refresh(t["id"])      # None: is agency ne Google nahi joda
            if google is not None:
                out["connections"] += 1
                out["readable"] += 1
                if apply:
                    store.save_google_refresh(t["id"], google)
                    out["rotated"] += 1
        except Exception:
            out["connections"] += 1
            out["failed"] += 1
    return out


def main():
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent.parent / ".env", encoding="utf-8-sig")
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()
    from store import get_store
    r = rotate_all(get_store(), args.apply)
    print(r)
    if r["failed"]:
        print("Kuch tokens nahi padhe ja sake. Purani key TOKEN_ENC_KEY_OLD mein daali hai? Ya wo token dobara connect karo.")
        sys.exit(1)
    if not args.apply:
        print("Ye sirf check tha. Sach mein rotate karne ke liye --apply lagao.")


if __name__ == "__main__":
    main()
