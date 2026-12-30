"""One authorized request per process. No background collection, SQL writes or SDK output in logs."""
import base64
import ctypes as c
import hashlib
import json
import os
import subprocess
import sys
from collections import deque
from pathlib import Path

LIBRARY = "/opt/barsan-quote-archive/v4/libWeWorkFinanceSdk_C.so"
LIBRARY_SHA256 = "d6738cc1c0182d7c89ddad8fd492fac1a6fac111a8efb32d65f9778917501cc2"
WINDOW = 200
LIMIT = 500


class Finance:
    def __init__(self, config):
        if hashlib.sha256(Path(LIBRARY).read_bytes()).hexdigest() != LIBRARY_SHA256:
            raise RuntimeError()
        lib = c.CDLL(LIBRARY)
        ptr, string, number = c.c_void_p, c.c_char_p, c.c_int

        def define(name, result, *params):
            fn = getattr(lib, name)
            fn.argtypes, fn.restype = list(params), result

        define("NewSdk", ptr)
        define("Init", number, ptr, string, string, string)
        define("NewSlice", ptr)
        define("GetChatData", number, ptr, c.c_uint64, c.c_uint32, string, string, number, ptr)
        define("DecryptData", number, string, string, ptr)
        define("GetContentFromSlice", ptr, ptr)
        define("GetSliceLen", number, ptr)
        define("FreeSlice", None, ptr)
        define("DestroySdk", None, ptr)
        self.lib = lib
        self.sdk = lib.NewSdk()
        self.pem = config["pem"]
        if not self.sdk or lib.Init(self.sdk, config["corp"].encode(), config["secret"].encode(), b""):
            self.close()
            raise RuntimeError()

    def close(self):
        if self.sdk:
            self.lib.DestroySdk(self.sdk)
            self.sdk = None

    def read(self, function, *args):
        result = self.lib.NewSlice()
        if not result:
            raise RuntimeError()
        try:
            if function(*args, result) != 0:
                raise RuntimeError()
            length = self.lib.GetSliceLen(result)
            start = self.lib.GetContentFromSlice(result)
            if not start or not 0 < length <= 32 * 1024 * 1024:
                raise RuntimeError()
            return json.loads(c.string_at(start, length).rstrip(b"\x00"))
        finally:
            self.lib.FreeSlice(result)

    def batch(self, after):
        result = self.read(self.lib.GetChatData, self.sdk, after, LIMIT, b"", b"", 4)
        if result.get("errcode") != 0 or not isinstance(result.get("chatdata"), list):
            raise RuntimeError()
        return result["chatdata"]

    def message(self, item):
        # Only the configured company's key for the indicated version, using the vendor protocol.
        key = subprocess.run(
            ["/usr/bin/openssl", "pkeyutl", "-decrypt", "-inkey", self.pem,
             "-pkeyopt", "rsa_padding_mode:pkcs1"],
            input=base64.b64decode(item["encrypt_random_key"], validate=True),
            capture_output=True, timeout=2, check=True).stdout
        if not key or b"\0" in key:
            raise RuntimeError()
        return self.read(self.lib.DecryptData, key, item["encrypt_chat_msg"].encode("ascii"))


def select_message(records, config, decode):
    actor, peer = config["actor"], config["peer"]
    for item in reversed(records):
        if item["publickey_ver"] != config["version"]:
            return {"state": "version"}
        msg = decode(item)
        if msg.get("roomid") != "":
            continue
        sender, recipients = msg.get("from"), msg.get("tolist")
        incoming = sender == peer and recipients == [actor]
        outgoing = sender == actor and recipients == [peer]
        if not (incoming or outgoing):
            continue
        at = int(msg["msgtime"])
        if at < config["earliest"]:
            return {"state": "waiting"}
        kind = msg.get("msgtype")
        if msg.get("action") != "send" or kind in ("revoke", "disagree", "agree"):
            return {"state": "revoked"}
        if outgoing:
            return {"state": "replied"}
        if kind != "text":
            return {"state": "media"}
        text = msg["text"]["content"]
        if not isinstance(text, str) or not text.strip():
            return {"state": "empty"}
        if len(text.encode("utf-16-le")) > 8000:
            return {"state": "oversize"}
        return {"state": "text", "at": at, "id": msg["msgid"], "text": text.strip()}
    return {"state": "waiting"}


def latest(config, sdk):
    after = int(config["cursor"])
    # The SDK cursor is uint64. Keep a bounded overlap, never assume contiguous sequence numbers.
    overlap = after
    records = deque()
    for _ in range(4):
        batch = sdk.batch(after)
        if not batch:
            return {**select_message(records, config, sdk.message), "cursor": str(overlap)}
        for item in sorted(batch, key=lambda m: int(m["seq"])):
            seq = int(item["seq"])
            if not after < seq < (1 << 64):
                raise RuntimeError()
            after = seq
            if len(records) == WINDOW:
                overlap = int(records.popleft()["seq"])
            records.append(item)
    # Upstream backlog: continue from the overlap on the next attempt, never draft from a partial page.
    return {"state": "catchup", "cursor": str(overlap)}


def review(config, sdk):
    """A separate opt-in cursor. Emit only approved direct text turns over the private pipe."""
    actor, since = config["actor"], config["approved"]
    if not since or actor in since:
        raise ValueError()
    after = int(config["cursor"])
    records = deque(maxlen=600)
    limited = False
    # An unusually large backlog must not stall sending. Keep the newest complete window.
    for _ in range(32):
        batch = sdk.batch(after)
        if not batch:
            break
        for item in sorted(batch, key=lambda m: int(m["seq"])):
            seq = int(item["seq"])
            if not after < seq < (1 << 64):
                raise RuntimeError()
            after = seq
            if len(records) == records.maxlen:
                limited = True
            records.append(item)
    else:
        raise RuntimeError()
    # Re-read the tail to join a delayed reply and handle recalls. Never use the live chat cursor.
    overlap = int(records[-81]["seq"]) if len(records) > 80 else int(config["cursor"])
    events = []
    for item in records:
        if item["publickey_ver"] != config["version"]:
            raise RuntimeError()
        msg = sdk.message(item)
        recipients, sender = msg.get("tolist"), msg.get("from")
        if msg.get("roomid") != "" or not isinstance(recipients, list) or len(recipients) != 1:
            continue
        if sender == actor:
            peer, outgoing = recipients[0], True
        elif recipients[0] == actor:
            peer, outgoing = sender, False
        else:
            continue
        if peer not in since:
            continue
        at = int(msg["msgtime"])
        if at < since[peer]:
            continue
        event = dict(peer=peer, at=at, sent=outgoing, id=msg["msgid"], kind="break")
        kind = msg.get("msgtype")
        if kind in ("revoke", "disagree", "agree") or msg.get("action") == "recall":
            event["kind"] = "reset"
        elif kind == "text" and msg.get("action") == "send":
            text = msg.get("text", {}).get("content")
            if isinstance(text, str) and 0 < len(text.strip()) <= 600:
                event.update(kind="text", text=text.strip())
        events.append(event)
    return dict(state="reviewed", events=events, limited=limited, cursor=str(overlap))


def main():
    config = json.load(sys.stdin)
    sdk = Finance(config)
    try:
        result = review(config, sdk) if config.get("mode") == "review" else latest(config, sdk)
        with os.fdopen(3, "wb") as pipe:
            pipe.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
    finally:
        sdk.close()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
