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
    def test_review_only_authorized_pair_since_time_and_no_unrelated_text(self):
        sdk = Fake([[item(1), item(2, roomid="x"), item(3, tolist=["staff","third"]),
                    item(4, **{"from":"other"}), item(5), item(6, **{"from":"staff","tolist":["external"]}),
                    item(7, msgtype="image"), item(8, action="recall",msgtype="revoke"),
                    item(9, text={"content":"x"*601})], []])
        config = dict(CONFIG, approved={"external":2002})
        result = MODULE["review"](config,sdk)
        self.assertEqual(result["cursor"],"0")
        self.assertFalse(result["limited"])
        self.assertEqual([e.get("text") for e in result["events"]],["demo5","demo6",None,None,None])
        self.assertEqual([e["kind"] for e in result["events"]],["text","text","break","reset","break"])
        self.assertEqual([e["sent"] for e in result["events"]][:2],[False,True])

    def test_review_window_keeps_uint64_and_overlap(self):
        n = (1<<63)+500
        sdk = Fake([[item(n+i*2) for i in range(500)], [item(n+i*2) for i in range(500,650)], []])
        result = MODULE["review"](dict(CONFIG,approved={"external":1}),sdk)
        self.assertTrue(result["limited"])
        self.assertEqual(result["cursor"], str(n+569*2))
        self.assertEqual(len(result["events"]),600)
        self.assertEqual(sdk.decoded[0],n+100)

    def test_review_stops_before_scope_or_version_errors(self):
        sdk = Fake([[item(1)],[]])
        for ids in ({},{"staff":1}):
            with self.assertRaises(ValueError):
                MODULE["review"](dict(CONFIG,approved=ids),sdk)
        self.assertEqual(sdk.visited,[])
        with self.assertRaises(RuntimeError):
            MODULE["review"](dict(CONFIG,approved={"external":1},version=2),sdk)
        with self.assertRaises(RuntimeError):
            MODULE["review"](dict(CONFIG,approved={"external":1}),Fake([[item(3)],[item(3)]]))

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
