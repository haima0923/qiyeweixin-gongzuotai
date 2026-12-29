"""Synthetic envelopes only. No external requests, credentials or customer messages."""
import runpy
import unittest
from pathlib import Path

MODULE = runpy.run_path(str(Path(__file__).resolve().parents[1] / "server" / "wecom-archive.py"))
CONFIG = dict(actor="staff", peer="external", version=4, earliest=1500, cursor="0")


def item(n, **extra):
    msg = {"msgid":str(n), "action":"send", "msgtype":"text", "from":"external", "tolist":["staff"],
           "msgtime":2000 + n, "roomid":"", "text":{"content":"demo" + str(n)}}
    return {"seq":n, "publickey_ver":4, "body":{**msg, **extra}}


def pick(*items):
    return MODULE["select_message"](items, CONFIG, lambda row: row["body"])


class Fake:
    def __init__(self, batches):
        self.batches = iter(batches)
        self.visited, self.decoded = [], []

    def batch(self, seq):
        self.visited.append(seq)
        return next(self.batches)

    def message(self, record):
        self.decoded.append(record["seq"])
        return record["body"]


class ArchiveTests(unittest.TestCase):
    def test_exact_pair_only(self):
        value = pick(item(1), item(2), item(3, roomid="group"), item(4, tolist=["staff","another"]),
                     item(5, tolist=["other"]), item(6, **{"from":"a-different-client"}))
        self.assertEqual(value, dict(state="text", text="demo2", id="2", at=2002))

    def test_never_fall_back(self):
        for state, latest in [
            ("revoked",item(2,action="recall")), ("revoked",item(2,msgtype="revoke")),
            ("revoked",item(2,msgtype="disagree")), ("media",item(2,msgtype="voice")),
            ("media",item(2,msgtype="image")), ("oversize",item(2,text={"content":"x"*4001})),
            ("empty",item(2,text={"content":" \t"})), ("waiting",item(2,msgtime=1499)),
            ("replied",item(2,**{"from":"staff", "tolist":["external"]})),
            ("version",{**item(2),"publickey_ver":2})]:
            self.assertEqual(pick(item(1),latest),{"state":state})

    def test_latest_across_pages(self):
        reader = Fake([[item(2),item(1)], [item(7),item(6)], []])
        result = MODULE["latest"](CONFIG,reader)
        self.assertEqual(reader.visited,[0,2,7])
        self.assertEqual(reader.decoded,[7])
        self.assertEqual(result["text"],"demo7")

    def test_64bit_cursor_and_bounded_window(self):
        seq = (1 << 63) + 123
        batch = [item(seq+i*2) for i in range(201)]
        reader = Fake([batch,[]])
        result = MODULE["latest"](CONFIG,reader)
        self.assertEqual(result["cursor"],str(seq))
        self.assertEqual(reader.visited,[0,seq+400])

    def test_no_answer_from_backlog_or_broken_sequence(self):
        reader = Fake([[item(n)] for n in range(1,5)])
        self.assertEqual(MODULE["latest"](CONFIG,reader)["state"],"catchup")
        self.assertFalse(reader.decoded)
        with self.assertRaises(RuntimeError):
            MODULE["latest"](CONFIG,Fake([[item(2)],[item(1)]]))


if __name__ == "__main__":
    unittest.main()
