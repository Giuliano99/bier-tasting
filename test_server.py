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
        for step in (1, 2, 3):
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
            "total": 3,
            "beers": [{"glass": 1, "name": "Pils", "houses": [], "tips": [
                {"name": "Anna", "guess": "Pils", "hit": True}, {"name": "Ben", "guess": None, "hit": False}]}]})
        self.t.host_action("step", {"step": 2})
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
        self.assertEqual(set(state), {"phase", "version", "timer", "beers", "players", "me"})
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


class HouseTest(TastingTest):
    """Alle Regeln der Einzelwertung gelten auch mit Häusern, dazu kommen die Haus-Tipps."""

    def setUp(self):
        super().setUp()
        self.t.teams = True

    def test_nothing_leaks_before_reveal(self):
        self.t.choose_house(self.anna, {"house": "Gryffindor"})
        self.t.choose_house(self.ben, {"house": "Slytherin"})
        self.t.update_me(self.anna, {"guesses": {"1": "pppp"}})
        self.t.update_house_guess(self.anna, {"glass": 1, "beer": "pppp"})
        self.assertEqual(self.t.player_state(self.ben)["house"]["guesses"], {})
        self.assertNotIn("house", self.t.player_state(""))

    def test_house_tips(self):
        for token in (self.anna, self.ben):
            self.t.choose_house(token, {"house": "Ravenclaw"})
        with self.assertRaises(ApiError):  # erst der eigene Tipp
            self.t.update_house_guess(self.anna, {"glass": 1, "beer": "pppp"})
        self.t.update_me(self.anna, {"guesses": {"1": "aaaa", "2": "pppp"}})
        self.t.update_house_guess(self.anna, {"glass": 2, "beer": "pppp"})
        self.t.update_house_guess(self.anna, {"glass": 1, "beer": "pppp"})  # wandert zu Glas 1
        house = self.t.player_state(self.ben)["house"]
        self.assertEqual((house["guesses"], house["waiting"]["1"]), ({"1": "pppp"}, ["Ben"]))
        self.assertEqual(self.reveal_houses(), [{"name": "Ravenclaw", "correct": 1, "place": 1}])

    def reveal_houses(self):
        return self.reveal()["houses"]

    def test_house_is_fixed_after_first_glass(self):
        self.t.choose_house(self.anna, {"house": "Ravenclaw"})
        self.t.choose_house(self.anna, {"house": "Slytherin"})
        self.t.host_action("timer", {"command": "start", "glass": 1})
        with self.assertRaises(ApiError):
            self.t.choose_house(self.anna, {"house": "Ravenclaw"})
        self.t.choose_house(self.ben, {"house": "Ravenclaw"})  # Nachzügler dürfen noch wählen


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
