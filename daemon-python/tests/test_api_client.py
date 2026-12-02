from unittest.mock import MagicMock, patch

import pytest
import requests

from src import api_client, constants
from src.api_client import (
    DAEMON_CHANNEL_HEADER,
    DAEMON_VERSION_HEADER,
    ApiClient,
    ApiClientError,
    AuthError,
    DaemonOutdatedError,
    QuarantinedError,
    ValidationError,
    fetch_calibrations,
    fetch_summary,
    fetch_version,
    ping_health,
)
from src.config import Config


def _config(tmp_path) -> Config:
    return Config(
        api_base_url="https://api.example.com",
        access_token="hots_pat_abc",
        hots_dir=None,
        extra_replay_dirs=(tmp_path,),
    )


def _response(status_code: int, json_body: dict) -> MagicMock:
    resp = MagicMock(spec=requests.Response)
    resp.status_code = status_code
    resp.json.return_value = json_body
    resp.raise_for_status.return_value = None
    return resp


def test_post_replay_success(tmp_path):
    client = ApiClient(_config(tmp_path))
    ok_response = _response(201, {"upserted": True, "matchId": "match-1"})

    with patch.object(client._session, "post", return_value=ok_response) as post:
        result = client.post_replay({"replayHash": "abc"})

    assert result.upserted is True
    assert result.match_id == "match-1"
    post.assert_called_once()
    assert post.call_args.kwargs["json"] == {"replayHash": "abc"}


def test_every_request_names_the_daemon_release(tmp_path):
    client = ApiClient(_config(tmp_path))
    assert client._session.headers[DAEMON_VERSION_HEADER] == constants.APP_VERSION


@pytest.mark.parametrize("beta", [False, True])
def test_every_request_names_the_update_channel_as_of_now(tmp_path, monkeypatch, beta):
    """`X-Daemon-Channel` is read when each request is prepared, so ticking "Canal bêta" shows up
    in the API's adoption view without restarting the daemon."""
    import requests as real_requests

    monkeypatch.setattr("src.config.is_beta_channel_enabled", lambda: beta)
    client = ApiClient(_config(tmp_path))
    prepared = client._session.prepare_request(real_requests.Request("GET", "https://api.example.com/ingest/version"))
    assert prepared.headers[DAEMON_CHANNEL_HEADER] == ("beta" if beta else "stable")
    assert prepared.headers[DAEMON_VERSION_HEADER] == constants.APP_VERSION


def test_post_replay_426_raises_daemon_outdated_without_retrying(tmp_path):
    client = ApiClient(_config(tmp_path))
    refused = _response(
        426,
        {"error": "Cette version du daemon n'est plus acceptée", "code": "daemon_outdated", "minDaemonVersion": "1.0.90"},
    )

    with patch.object(client._session, "post", return_value=refused) as post, patch("src.api_client.time.sleep") as sleep:
        with pytest.raises(DaemonOutdatedError) as excinfo:
            client.post_replay({"replayHash": "abc"})

    assert post.call_count == 1
    sleep.assert_not_called()
    assert excinfo.value.min_version == "1.0.90"
    assert "n'est plus acceptée" in str(excinfo.value)


def test_post_replay_426_without_a_json_body_still_names_the_problem(tmp_path):
    client = ApiClient(_config(tmp_path))
    refused = _response(426, {})
    refused.json.side_effect = ValueError("no json")
    refused.text = "Upgrade Required"

    with patch.object(client._session, "post", return_value=refused):
        with pytest.raises(DaemonOutdatedError) as excinfo:
            client.post_replay({"replayHash": "abc"})

    assert excinfo.value.min_version is None
    assert constants.APP_VERSION in str(excinfo.value)


def test_post_replay_stale_version(tmp_path):
    client = ApiClient(_config(tmp_path))
    ok_response = _response(200, {"upserted": False, "matchId": "match-1", "reason": "stale_version"})

    with patch.object(client._session, "post", return_value=ok_response):
        result = client.post_replay({"replayHash": "abc"})

    assert result.upserted is False
    assert result.reason == "stale_version"


def test_post_replay_auth_error_not_retried(tmp_path):
    client = ApiClient(_config(tmp_path))
    unauthorized = _response(401, {"error": "Invalid or revoked token"})

    with patch.object(client._session, "post", return_value=unauthorized) as post:
        with pytest.raises(AuthError):
            client.post_replay({"replayHash": "abc"})

    post.assert_called_once()


def test_post_replay_validation_error_not_retried(tmp_path):
    client = ApiClient(_config(tmp_path))
    bad_request = _response(400, {"error": {"fieldErrors": {"map": ["Required"]}}})

    with patch.object(client._session, "post", return_value=bad_request) as post:
        with pytest.raises(ValidationError) as exc_info:
            client.post_replay({"replayHash": "abc"})

    assert exc_info.value.detail == {"error": {"fieldErrors": {"map": ["Required"]}}}
    post.assert_called_once()


def test_post_replay_quarantined_raises_and_not_retried(tmp_path):
    client = ApiClient(_config(tmp_path))
    quarantined = _response(202, {"quarantined": True, "baseBuild": 93943})

    with patch.object(client._session, "post", return_value=quarantined) as post:
        with pytest.raises(QuarantinedError) as exc_info:
            client.post_replay({"replayHash": "abc"})

    assert exc_info.value.base_build == 93943
    post.assert_called_once()


def test_post_replay_retries_network_errors_then_raises(tmp_path):
    client = ApiClient(_config(tmp_path))

    with patch.object(client._session, "post", side_effect=requests.ConnectionError("offline")) as post:
        with patch("src.api_client.time.sleep"):
            with pytest.raises(ApiClientError):
                client.post_replay({"replayHash": "abc"})

    assert post.call_count == 4


def test_post_replay_retries_then_succeeds(tmp_path):
    client = ApiClient(_config(tmp_path))
    ok_response = _response(201, {"upserted": True, "matchId": "match-1"})

    with patch.object(
        client._session, "post", side_effect=[requests.ConnectionError("offline"), ok_response]
    ) as post:
        with patch("src.api_client.time.sleep"):
            result = client.post_replay({"replayHash": "abc"})

    assert result.upserted is True
    assert post.call_count == 2


def test_post_replay_retries_5xx_then_raises(tmp_path):
    client = ApiClient(_config(tmp_path))
    server_error = _response(503, {"error": "unavailable"})

    with patch.object(client._session, "post", return_value=server_error) as post:
        with patch("src.api_client.time.sleep"):
            with pytest.raises(ApiClientError):
                client.post_replay({"replayHash": "abc"})

    assert post.call_count == 4


def test_post_draft_snapshot_success(tmp_path):
    client = ApiClient(_config(tmp_path))
    ok_response = _response(202, {"status": "ok"})

    with patch.object(client._session, "post", return_value=ok_response) as post:
        assert client.post_draft_snapshot({"capturedAt": "now"}) is True

    post.assert_called_once()
    assert post.call_args.args[0] == "https://api.example.com/draft/snapshot"
    assert post.call_args.kwargs["json"] == {"capturedAt": "now"}


def test_post_draft_snapshot_false_on_rejection(tmp_path):
    client = ApiClient(_config(tmp_path))
    bad_response = _response(400, {"error": "invalid"})

    with patch.object(client._session, "post", return_value=bad_response):
        assert client.post_draft_snapshot({"capturedAt": "now"}) is False


def test_post_draft_snapshot_false_on_network_error_not_retried(tmp_path):
    client = ApiClient(_config(tmp_path))

    with patch.object(client._session, "post", side_effect=requests.ConnectionError("offline")) as post:
        assert client.post_draft_snapshot({"capturedAt": "now"}) is False

    post.assert_called_once()


def test_post_samples_success(tmp_path):
    client = ApiClient(_config(tmp_path))
    ok_response = _response(202, {"status": "ok"})
    points = [{"x": 1.0, "y": 2.0}]

    with patch.object(client._session, "post", return_value=ok_response) as post:
        assert client.post_samples("dragon-shire", points) is True

    post.assert_called_once()
    assert post.call_args.args[0] == "https://api.example.com/spatial/samples"
    assert post.call_args.kwargs["json"] == {"mapId": "dragon-shire", "points": points}


def test_post_samples_false_on_rejection(tmp_path):
    client = ApiClient(_config(tmp_path))
    bad_response = _response(400, {"error": "invalid"})

    with patch.object(client._session, "post", return_value=bad_response):
        assert client.post_samples("dragon-shire", [{"x": 1.0, "y": 2.0}]) is False


def test_post_samples_false_on_network_error_not_retried(tmp_path):
    client = ApiClient(_config(tmp_path))

    with patch.object(client._session, "post", side_effect=requests.ConnectionError("offline")) as post:
        assert client.post_samples("dragon-shire", [{"x": 1.0, "y": 2.0}]) is False

    post.assert_called_once()


def test_fetch_calibrations_returns_body_on_200():
    body = {"dragon-shire": {"minX": -100.0, "maxX": 100.0, "minY": -100.0, "maxY": 100.0}}
    with patch("src.api_client.requests.get", return_value=_response(200, body)) as get:
        assert fetch_calibrations("https://api.example.com", "hots_pat_abc") == body
    assert get.call_args.args[0] == "https://api.example.com/spatial/calibrations/by-layer"
    assert get.call_args.kwargs["headers"] == api_client.daemon_headers("hots_pat_abc")


def test_fetch_calibrations_none_on_401():
    with patch("src.api_client.requests.get", return_value=_response(401, {"error": "Invalid token"})):
        assert fetch_calibrations("https://api.example.com", "bad-token") is None


def test_fetch_calibrations_none_on_network_error():
    with patch("src.api_client.requests.get", side_effect=requests.ConnectionError("offline")):
        assert fetch_calibrations("https://api.example.com", "hots_pat_abc") is None


def test_post_ingest_error_success(tmp_path):
    client = ApiClient(_config(tmp_path))
    ok_response = _response(202, {"status": "ok"})

    with patch.object(client._session, "post", return_value=ok_response) as post:
        assert client.post_ingest_error({"errorType": "parse", "errorMessage": "boom"}) is True

    post.assert_called_once()
    assert post.call_args.args[0] == "https://api.example.com/ingest/errors"
    assert post.call_args.kwargs["json"] == {"errorType": "parse", "errorMessage": "boom"}


def test_post_ingest_error_true_on_permanent_rejection(tmp_path):
    """A 400 will never succeed on retry (old API not knowing the errorType, oversized text):
    True means "delivered or undeliverable -- drop it" so the offline queue isn't blocked."""
    client = ApiClient(_config(tmp_path))
    bad_response = _response(400, {"error": "invalid"})

    with patch.object(client._session, "post", return_value=bad_response):
        assert client.post_ingest_error({"errorType": "parse", "errorMessage": "boom"}) is True


def test_post_ingest_error_false_on_retryable_statuses(tmp_path):
    client = ApiClient(_config(tmp_path))
    for status in (401, 408, 429, 500, 503):
        with patch.object(client._session, "post", return_value=_response(status, {"error": "x"})):
            assert client.post_ingest_error({"errorType": "parse", "errorMessage": "boom"}) is False, status


def test_post_ingest_error_false_on_network_error_not_retried(tmp_path):
    client = ApiClient(_config(tmp_path))

    with patch.object(client._session, "post", side_effect=requests.ConnectionError("offline")) as post:
        assert client.post_ingest_error({"errorType": "parse", "errorMessage": "boom"}) is False

    post.assert_called_once()


def test_ping_health_true_on_200():
    with patch("src.api_client.requests.get", return_value=_response(200, {"status": "ok"})) as get:
        assert ping_health("https://api.example.com/") is True
    get.assert_called_once_with("https://api.example.com/health", timeout=3.0)


def test_ping_health_false_on_non_200():
    with patch("src.api_client.requests.get", return_value=_response(503, {})):
        assert ping_health("https://api.example.com") is False


def test_ping_health_false_on_network_error():
    with patch("src.api_client.requests.get", side_effect=requests.ConnectionError("offline")):
        assert ping_health("https://api.example.com") is False


def test_fetch_summary_returns_body_on_200():
    body = {"gamesPlayed": 42, "wins": 20, "winrate": 0.47, "avgDurationSeconds": 1200}
    with patch("src.api_client.requests.get", return_value=_response(200, body)) as get:
        assert fetch_summary("https://api.example.com", "hots_pat_abc") == body
    assert get.call_args.kwargs["headers"] == api_client.daemon_headers("hots_pat_abc")


def test_fetch_summary_none_on_401():
    with patch("src.api_client.requests.get", return_value=_response(401, {"error": "Invalid token"})):
        assert fetch_summary("https://api.example.com", "bad-token") is None


def test_fetch_summary_none_on_network_error():
    with patch("src.api_client.requests.get", side_effect=requests.ConnectionError("offline")):
        assert fetch_summary("https://api.example.com", "hots_pat_abc") is None


def test_fetch_version_returns_body_on_200():
    body = {"apiVersion": "1.1.0", "minParserVersion": "1.0"}
    with patch("src.api_client.requests.get", return_value=_response(200, body)) as get:
        assert fetch_version("https://api.example.com", "hots_pat_abc") == body
    assert get.call_args.args[0] == "https://api.example.com/ingest/version"
    assert get.call_args.kwargs["headers"] == {
        "Authorization": "Bearer hots_pat_abc",
        DAEMON_VERSION_HEADER: constants.APP_VERSION,
        DAEMON_CHANNEL_HEADER: "stable",
    }


def test_fetch_version_none_on_401():
    with patch("src.api_client.requests.get", return_value=_response(401, {"error": "Invalid token"})):
        assert fetch_version("https://api.example.com", "bad-token") is None


def test_fetch_version_none_on_network_error():
    with patch("src.api_client.requests.get", side_effect=requests.ConnectionError("offline")):
        assert fetch_version("https://api.example.com", "hots_pat_abc") is None

class _FakeResponse:
    def __init__(self, status_code: int, body: object) -> None:
        self.status_code = status_code
        self._body = body

    def json(self) -> object:
        return self._body


def test_fetch_web_origin_returns_the_advertised_origin(monkeypatch):
    monkeypatch.setattr(
        api_client.requests,
        "get",
        lambda *a, **k: _FakeResponse(200, {"status": "ok", "webOrigin": "https://web.test"}),
    )
    assert api_client.fetch_web_origin("https://api.test") == "https://web.test"


def test_fetch_web_origin_returns_none_on_failure(monkeypatch):
    def boom(*_a, **_k):
        raise api_client.requests.RequestException("down")

    monkeypatch.setattr(api_client.requests, "get", boom)
    assert api_client.fetch_web_origin("https://api.test") is None


def test_fetch_web_origin_returns_none_when_absent(monkeypatch):
    monkeypatch.setattr(
        api_client.requests, "get", lambda *a, **k: _FakeResponse(200, {"status": "ok"})
    )
    assert api_client.fetch_web_origin("https://api.test") is None


def test_post_daemon_token_sends_the_verifier_and_returns_the_token(monkeypatch):
    captured = {}

    def fake_post(url, json=None, timeout=None):
        captured["url"] = url
        captured["json"] = json
        return _FakeResponse(201, {"token": "hots_pat_deadbeef"})

    monkeypatch.setattr(api_client.requests, "post", fake_post)
    token = api_client.post_daemon_token("https://api.test/", "the-code", "the-verifier")
    assert token == "hots_pat_deadbeef"
    assert captured["url"] == "https://api.test/auth/daemon/token"
    assert captured["json"] == {"code": "the-code", "codeVerifier": "the-verifier"}


def test_post_daemon_token_returns_none_on_invalid_grant(monkeypatch):
    monkeypatch.setattr(
        api_client.requests, "post", lambda *a, **k: _FakeResponse(400, {"error": "invalid_grant"})
    )
    assert api_client.post_daemon_token("https://api.test", "c", "v") is None


def test_post_daemon_token_returns_none_on_network_error(monkeypatch):
    def boom(*_a, **_k):
        raise api_client.requests.RequestException("down")

    monkeypatch.setattr(api_client.requests, "post", boom)
    assert api_client.post_daemon_token("https://api.test", "c", "v") is None


def test_lookup_matches_posts_ids_and_returns_the_matches(tmp_path):
    client = api_client.ApiClient(_config(tmp_path))
    response = MagicMock(status_code=200)
    response.json.return_value = {"matches": [{"matchId": "m1"}]}
    with patch.object(client._session, "post", return_value=response) as post:
        result = client.lookup_matches(match_ids=["m1"], replay_hashes=["h" * 64])
    assert result == [{"matchId": "m1"}]
    assert post.call_args.kwargs["json"] == {"replayHashes": ["h" * 64], "matchIds": ["m1"]}
    assert post.call_args.args[0].endswith("/ingest/matches/lookup")


def test_lookup_matches_returns_none_when_unreachable_or_rejected(tmp_path):
    client = api_client.ApiClient(_config(tmp_path))
    with patch.object(client._session, "post", side_effect=requests.ConnectionError("down")):
        assert client.lookup_matches(match_ids=["m1"]) is None
    with patch.object(client._session, "post", return_value=MagicMock(status_code=400)):
        assert client.lookup_matches(match_ids=["m1"]) is None


def test_fetch_version_passes_the_min_heroprotocol_version_through():
    body = {"apiVersion": "9", "minParserVersion": "1.16", "minHeroprotocolVersion": "2.55.16.1"}
    response = MagicMock(status_code=200)
    response.json.return_value = body
    with patch("src.api_client.requests.get", return_value=response):
        info = api_client.fetch_version("https://api.example.com", "tok")
    assert info["minHeroprotocolVersion"] == "2.55.16.1"


# -- "API unreachable" vs "500 on this payload" ------------------------------------------------

from src.api_client import ApiUnavailableError, PayloadRejectedError  # noqa: E402


def _post_replay_with(client, post_side_effect, health_status=200):
    health = MagicMock(side_effect=requests.ConnectionError("down")) if health_status is None else MagicMock(
        return_value=_response(health_status, {"status": "ok"})
    )
    with patch.object(client._session, "post", side_effect=post_side_effect) as post:
        with patch.object(client._session, "get", health):
            with patch("src.api_client.time.sleep"):
                try:
                    client.post_replay({"replayHash": "abc"})
                except ApiClientError as err:
                    return err, post, health
    raise AssertionError("post_replay did not raise")


@pytest.mark.parametrize("status", [502, 503, 504, 408, 429])
def test_gateway_and_availability_statuses_mean_the_api_is_unavailable(tmp_path, status):
    err, post, health = _post_replay_with(ApiClient(_config(tmp_path)), [_response(status, {})] * 4)
    assert type(err) is ApiUnavailableError
    assert post.call_count == 4
    health.assert_not_called()  # no need to ask: these statuses say it already


def test_network_errors_mean_the_api_is_unavailable(tmp_path):
    err, _post, health = _post_replay_with(
        ApiClient(_config(tmp_path)), requests.ConnectionError("offline")
    )
    assert type(err) is ApiUnavailableError
    health.assert_not_called()


def test_a_500_while_the_api_and_its_db_are_healthy_is_a_payload_rejection(tmp_path):
    err, post, health = _post_replay_with(
        ApiClient(_config(tmp_path)), [_response(500, {"error": "Internal server error"})] * 4, health_status=200
    )
    assert type(err) is PayloadRejectedError
    assert err.status_code == 500
    assert post.call_count == 4  # still retried first: a 500 can be a transient hiccup
    health.assert_called_once()
    assert health.call_args.args[0] == "https://api.example.com/health/db"


@pytest.mark.parametrize("health_status", [503, 500, None])
def test_a_500_while_the_db_health_check_fails_is_an_outage(tmp_path, health_status):
    err, _post, _health = _post_replay_with(
        ApiClient(_config(tmp_path)), [_response(500, {})] * 4, health_status=health_status
    )
    assert type(err) is ApiUnavailableError


def test_only_the_last_failure_decides(tmp_path):
    """Network errors then a 500 on the last try, with the API healthy: rejected. A 500 then the
    network going away: unavailable (the payload never got a definitive answer)."""
    client = ApiClient(_config(tmp_path))
    offline = requests.ConnectionError("offline")
    err, _p, _h = _post_replay_with(client, [offline, offline, offline, _response(500, {})])
    assert type(err) is PayloadRejectedError
    err, _p, health = _post_replay_with(client, [_response(500, {})] * 3 + [offline])
    assert type(err) is ApiUnavailableError
    health.assert_not_called()


def test_both_new_errors_are_api_client_errors(tmp_path):
    """`ingest_file` and older callers catch `ApiClientError`: the split must stay under it."""
    assert issubclass(ApiUnavailableError, ApiClientError)
    assert issubclass(PayloadRejectedError, ApiClientError)
    assert not issubclass(PayloadRejectedError, (AuthError, ValidationError, QuarantinedError))
