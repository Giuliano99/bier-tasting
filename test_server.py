import tempfile
import unittest
from pathlib import Path
from unittest import mock

from server import PIN_ATTEMPTS, ApiError, PinGuard, Tasting, client_address, join_url


class TastingTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = Path(self.dir.name) / "t.json"
        self.t = Tasting(self.path, "1234", 360)
        self.t.host_action("beers", {"beers": [
            {"id": "zzzz", "name": "Zwickl"}, {"id": "aaaa", "name": "Alt"}, {"id": "pppp", "name": "Pils"}]})
        self.t.host_action("phase", {"phase": "tasting"})
        self.anna = self.t.join({"name": "Anna"})["token"]
        self.ben = self.t.join({"name": "Ben"})["token"]
        self.solution = {"1": "pppp", "2": "aaaa", "3": "zzzz"}

    def reveal(self):
        self.t.host_action("solution", {"solution": self.solution})
        self.t.host_action("phase", {"phase": "revealing"})
        for step in (1, 2, 3, 4):
            self.t.host_action("step", {"step": step})
        self.t.host_action("phase", {"phase": "revealed"})
        return self.t.player_state(self.anna)["results"]

    def test_scoring(self):
        self.t.update_me(self.anna, {"guesses": self.solution, "ranking": [2, 1, 3]})
        self.t.update_me(self.ben, {"guesses": {"1": "pppp"}, "ranking": [2, 3, 1]})
        r = self.reveal()
        self.assertEqual([(b["name"], b["average"], b["place"]) for b in r["beers"]],
                         [("Alt", 1.0, 1), ("Pils", 2.5, 2), ("Zwickl", 2.5, 2)])
        self.assertEqual([(p["name"], p["correct"]) for p in r["guessers"]], [("Anna", 3), ("Ben", 1)])

    def test_incomplete_ranking_is_ignored(self):
        self.t.update_me(self.anna, {"ranking": [3, 2, 1]})
        self.t.update_me(self.ben, {"ranking": [1]})
        r = self.reveal()
        self.assertEqual(r["rankings"], 1)
        self.assertEqual(r["beers"][0]["glass"], 3)

    def test_reveals_one_beer_at_a_time(self):
        self.t.update_me(self.anna, {"guesses": {"1": "pppp"}, "ranking": [2, 1, 3]})
        self.t.host_action("solution", {"solution": self.solution})
        self.t.host_action("phase", {"phase": "revealing"})
        self.assertEqual(self.t.player_state(self.anna)["reveal"]["beers"], [])
        self.t.host_action("step", {"step": 1})
        self.t.host_action("step", {"step": 1})  # Doppeltipp
        state = self.t.player_state(self.anna)
        self.assertNotIn("results", state)
        self.assertEqual(state["reveal"], {
            "total": 3, "guessers": None,
            "beers": [{"glass": 1, "name": "Pils", "tips": [
                {"name": "Anna", "guess": "Pils", "hit": True}, {"name": "Ben", "guess": None, "hit": False}]}]})
        for step in (2, 3):
            self.t.host_action("step", {"step": step})
        self.assertIsNone(self.t.player_state(self.anna)["reveal"]["guessers"])
        with self.assertRaises(ApiError):
            self.t.host_action("phase", {"phase": "revealed"})

    def test_timer(self):
        def timer(command=None, **extra):
            if command:
                self.t.host_action("timer", dict(command=command, **extra))
            state = self.t.player_state(self.anna)["timer"]
            return state["glass"], state["running"], state["remaining"]

        with mock.patch("server.time.time") as now:
            now.return_value = 1000
            self.assertEqual(timer(), (0, False, 0))
            self.assertEqual(timer("start", glass=1), (1, True, 360))
            now.return_value = 1100
            self.assertEqual(timer("start", glass=1), (1, True, 260))  # Doppeltipp
            self.assertEqual(timer("pause"), (1, False, 260))
            now.return_value = 2000
            self.assertEqual(timer("resume"), (1, True, 260))
            now.return_value = 3000
            self.assertEqual(timer(), (1, True, 0))
            timer("start", glass=2)
            timer("start", glass=3)
            self.assertEqual(timer("start", glass=4), (3, True, 360))  # nur drei Biere

    def test_no_rankings(self):
        self.assertIsNone(self.reveal()["beers"][0]["average"])

    def test_nothing_leaks_before_reveal(self):
        self.t.host_action("solution", {"solution": self.solution})
        state = self.t.player_state(self.anna)
        self.assertEqual(set(state), {"phase", "timer", "beers", "players", "me"})
        self.assertEqual([b["name"] for b in state["beers"]], ["Alt", "Pils", "Zwickl"])

    def test_invalid_input_is_dropped(self):
        self.t.update_me(self.anna, {"guesses": {"1": "aaaa", "2": "aaaa", "9": "pppp", "3": []},
                                     "ranking": [1, 1, 7, "2", True], "notes": {"1": 5}})
        me = self.t.player_state(self.anna)["me"]
        self.assertEqual((me["guesses"], me["ranking"], me["notes"]), ({"1": "aaaa"}, [1], {}))

    def test_locked_after_reveal(self):
        self.reveal()
        with self.assertRaises(ApiError):
            self.t.update_me(self.anna, {})

    def test_needs_complete_solution_and_unique_name(self):
        with self.assertRaises(ApiError):
            self.t.host_action("phase", {"phase": "revealing"})
        with self.assertRaises(ApiError):
            self.t.join({"name": " anna "})

    def test_survives_restart(self):
        self.t.update_me(self.anna, {"ranking": [2]})
        self.assertEqual(Tasting(self.path).player_state(self.anna)["me"]["ranking"], [2])


class PublicAccessTest(unittest.TestCase):
    def test_pin_guard_blocks_only_the_guessing_address(self):
        guard = PinGuard()
        for _ in range(PIN_ATTEMPTS):
            with self.assertRaises(ApiError) as error:
                guard.check("a", "falsch", "1234")
            self.assertEqual(error.exception.status, 403)
        with self.assertRaises(ApiError) as error:
            guard.check("a", "1234", "1234")
        self.assertEqual(error.exception.status, 429)
        guard.check("b", "1234", "1234")

    def test_client_address(self):
        self.assertEqual(client_address("127.0.0.1", "203.0.113.5"), "203.0.113.5")
        self.assertEqual(client_address("192.168.0.9", "203.0.113.5"), "192.168.0.9")  # gefälschter Header
        self.assertEqual(client_address("127.0.0.1", "2001:db8::1"), client_address("127.0.0.1", "2001:db8::2"))

    def test_join_url(self):
        self.assertEqual(join_url("bier.gg-apps.de", "https"), "https://bier.gg-apps.de/")
        self.assertEqual(join_url("192.168.0.9:8080"), "http://192.168.0.9:8080/")


if __name__ == "__main__":
    unittest.main()
