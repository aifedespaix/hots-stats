import json
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from src import config
from src.config import (
    ConfigError,
    config_exists,
    config_file_path,
    default_hots_dir,
    derive_hots_dir_from_replays_dir,
    is_auto_update_enabled,
    load_config,
    open_config_folder,
    save_config,
)


@pytest.fixture(autouse=True)
def _clear_env(monkeypatch):
    for key in ("HOTS_API_BASE_URL", "HOTS_ACCESS_TOKEN", "HOTS_DIR", "HOTS_REPLAYS_DIR", "APPDATA"):
        monkeypatch.delenv(key, raising=False)


def test_load_config_from_env_vars(monkeypatch, tmp_path):
    monkeypatch.setenv("HOTS_API_BASE_URL", "https://api.example.com/")
    monkeypatch.setenv("HOTS_ACCESS_TOKEN", "hots_pat_abc")
    monkeypatch.setenv("HOTS_REPLAYS_DIR", str(tmp_path))

    config = load_config()

    assert config.api_base_url == "https://api.example.com"  # trailing slash stripped
    assert config.access_token == "hots_pat_abc"
    # A legacy HOTS_REPLAYS_DIR is still watched, just as an "extra" folder.
    assert config.extra_replay_dirs == (tmp_path,)


def test_load_config_missing_token_raises(monkeypatch, tmp_path):
    monkeypatch.setenv("HOTS_API_BASE_URL", "https://api.example.com")
    monkeypatch.setenv("HOTS_REPLAYS_DIR", str(tmp_path))

    with pytest.raises(ConfigError):
        load_config()


def test_load_config_reads_config_file(monkeypatch, tmp_path):
    appdata = tmp_path / "AppData"
    config_dir = appdata / "hots-analytics"
    config_dir.mkdir(parents=True)
    (config_dir / "config.json").write_text(
        json.dumps(
            {
                "apiBaseUrl": "https://api.example.com",
                "accessToken": "hots_pat_from_file",
                "replaysDir": str(tmp_path),
            }
        )
    )
    monkeypatch.setenv("APPDATA", str(appdata))

    config = load_config()

    assert config.access_token == "hots_pat_from_file"


def test_load_config_env_overrides_file(monkeypatch, tmp_path):
    appdata = tmp_path / "AppData"
    config_dir = appdata / "hots-analytics"
    config_dir.mkdir(parents=True)
    (config_dir / "config.json").write_text(
        json.dumps(
            {
                "apiBaseUrl": "https://from-file.example.com",
                "accessToken": "hots_pat_from_file",
                "replaysDir": str(tmp_path),
            }
        )
    )
    monkeypatch.setenv("APPDATA", str(appdata))
    monkeypatch.setenv("HOTS_ACCESS_TOKEN", "hots_pat_from_env")

    config = load_config()

    assert config.access_token == "hots_pat_from_env"
    assert config.api_base_url == "https://from-file.example.com"


def test_default_hots_dir_returns_the_root_when_present(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    root = tmp_path / "Documents" / "Heroes of the Storm"
    (root / "Accounts" / "1" / "1-Hero-1-1" / "Replays" / "Multiplayer").mkdir(parents=True)

    assert default_hots_dir() == root


def test_default_hots_dir_returns_none_when_absent(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)

    assert default_hots_dir() is None


def test_derive_hots_dir_from_legacy_replays_dir(tmp_path):
    legacy = (
        tmp_path / "Documents" / "Heroes of the Storm" / "Accounts" / "415612224"
        / "2-Hero-1-4929240" / "Replays" / "Multiplayer"
    )

    assert derive_hots_dir_from_replays_dir(legacy) == tmp_path / "Documents" / "Heroes of the Storm"


def test_derive_hots_dir_returns_none_without_an_accounts_segment(tmp_path):
    assert derive_hots_dir_from_replays_dir(tmp_path / "somewhere" / "else") is None
def test_config_exists_false_before_save_true_after(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))

    assert config_exists() is False

    save_config("https://api.example.com", "hots_pat_abc", str(tmp_path))

    assert config_exists() is True
    saved = json.loads(config_file_path().read_text(encoding="utf-8"))
    assert saved == {
        "apiBaseUrl": "https://api.example.com",
        "accessToken": "hots_pat_abc",
        "hotsDir": str(tmp_path),
        "draftFeatureEnabled": True,
        "draftHotkey": "ctrl+shift+d",
        "autoUpdateEnabled": True,
    }


def test_save_config_strips_trailing_slash_from_api_base_url(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))

    save_config("https://api.example.com/", "hots_pat_abc", str(tmp_path))

    saved = json.loads(config_file_path().read_text(encoding="utf-8"))
    assert saved["apiBaseUrl"] == "https://api.example.com"


def test_load_config_defaults_draft_fields_when_absent(monkeypatch, tmp_path):
    monkeypatch.setenv("HOTS_API_BASE_URL", "https://api.example.com")
    monkeypatch.setenv("HOTS_ACCESS_TOKEN", "hots_pat_abc")
    monkeypatch.setenv("HOTS_REPLAYS_DIR", str(tmp_path))

    config = load_config()

    assert config.draft_feature_enabled is True
    assert config.draft_hotkey == "ctrl+shift+d"


def test_save_and_load_config_round_trips_draft_fields(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))

    save_config(
        "https://api.example.com",
        "hots_pat_abc",
        str(tmp_path),
        draft_feature_enabled=False,
        draft_hotkey="ctrl+alt+g",
    )

    config = load_config()

    assert config.draft_feature_enabled is False
    assert config.draft_hotkey == "ctrl+alt+g"


def test_load_config_draft_hotkey_env_override(monkeypatch, tmp_path):
    monkeypatch.setenv("HOTS_API_BASE_URL", "https://api.example.com")
    monkeypatch.setenv("HOTS_ACCESS_TOKEN", "hots_pat_abc")
    monkeypatch.setenv("HOTS_REPLAYS_DIR", str(tmp_path))
    monkeypatch.setenv("HOTS_DRAFT_HOTKEY", "ctrl+alt+g")

    config = load_config()

    assert config.draft_hotkey == "ctrl+alt+g"


def test_load_config_defaults_auto_update_enabled_when_absent(monkeypatch, tmp_path):
    monkeypatch.setenv("HOTS_API_BASE_URL", "https://api.example.com")
    monkeypatch.setenv("HOTS_ACCESS_TOKEN", "hots_pat_abc")
    monkeypatch.setenv("HOTS_REPLAYS_DIR", str(tmp_path))

    assert load_config().auto_update_enabled is True


def test_save_and_load_config_round_trips_auto_update_enabled(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))

    save_config("https://api.example.com", "hots_pat_abc", str(tmp_path), auto_update_enabled=False)

    assert load_config().auto_update_enabled is False


def test_is_auto_update_enabled_true_when_no_config_file(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))

    assert is_auto_update_enabled() is True


def test_is_auto_update_enabled_reads_saved_value(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    save_config("https://api.example.com", "hots_pat_abc", str(tmp_path), auto_update_enabled=False)

    assert is_auto_update_enabled() is False


def test_is_auto_update_enabled_true_on_unreadable_config(monkeypatch, tmp_path):
    appdata = tmp_path / "AppData"
    config_dir = appdata / "hots-analytics"
    config_dir.mkdir(parents=True)
    (config_dir / "config.json").write_text("not json")
    monkeypatch.setenv("APPDATA", str(appdata))

    assert is_auto_update_enabled() is True


# -- open_config_folder -------------------------------------------------------


def test_open_config_folder_creates_the_directory_if_missing(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    monkeypatch.setattr(config.sys, "platform", "linux")
    monkeypatch.setattr(config.subprocess, "Popen", MagicMock())

    open_config_folder()

    assert config_file_path().parent.is_dir()


def test_open_config_folder_uses_startfile_on_windows(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    monkeypatch.setattr(config.sys, "platform", "win32")
    startfile = MagicMock()
    monkeypatch.setattr(config.os, "startfile", startfile, raising=False)

    open_config_folder()

    startfile.assert_called_once_with(str(config_file_path().parent))


def test_open_config_folder_uses_open_on_macos(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    monkeypatch.setattr(config.sys, "platform", "darwin")
    popen = MagicMock()
    monkeypatch.setattr(config.subprocess, "Popen", popen)

    open_config_folder()

    popen.assert_called_once_with(["open", str(config_file_path().parent)])


def test_open_config_folder_swallows_errors(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    monkeypatch.setattr(config.sys, "platform", "linux")
    monkeypatch.setattr(config.subprocess, "Popen", MagicMock(side_effect=OSError("no xdg-open")))

    open_config_folder()  # must not raise


def _write_config(tmp_path, monkeypatch, values):
    path = tmp_path / "config.json"
    path.write_text(json.dumps(values), encoding="utf-8")
    monkeypatch.setattr(config, "config_file_path", lambda: path)
    monkeypatch.delenv("HOTS_ACCESS_TOKEN", raising=False)
    return path


def test_clear_access_token_blanks_only_the_token(tmp_path, monkeypatch):
    path = _write_config(
        tmp_path, monkeypatch,
        {"apiBaseUrl": "https://a", "accessToken": "hots_pat_x", "hotsDir": "C:/h", "draftHotkey": "F9"},
    )
    assert config.has_access_token() is True
    config.clear_access_token()
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["accessToken"] == ""
    assert saved["hotsDir"] == "C:/h" and saved["draftHotkey"] == "F9" and saved["apiBaseUrl"] == "https://a"
    assert config.has_access_token() is False


def test_clear_access_token_without_a_config_file_does_nothing(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "config_file_path", lambda: tmp_path / "missing.json")
    monkeypatch.delenv("HOTS_ACCESS_TOKEN", raising=False)
    config.clear_access_token()
    assert not (tmp_path / "missing.json").exists()
    assert config.has_access_token() is False


def test_has_access_token_accepts_the_environment_override(tmp_path, monkeypatch):
    _write_config(tmp_path, monkeypatch, {"accessToken": ""})
    monkeypatch.setenv("HOTS_ACCESS_TOKEN", "hots_pat_env")
    assert config.has_access_token() is True


def test_has_access_token_is_true_for_a_corrupt_config_file(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    path.write_text("{not json", encoding="utf-8")
    monkeypatch.setattr(config, "config_file_path", lambda: path)
    monkeypatch.delenv("HOTS_ACCESS_TOKEN", raising=False)
    assert config.has_access_token() is True


def test_beta_channel_is_off_by_default_and_without_a_config_file(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    assert config.is_beta_channel_enabled() is False
    config.set_beta_channel_enabled(True)  # no config file yet: nothing to opt in
    assert config.is_beta_channel_enabled() is False


def test_beta_channel_opt_in_survives_a_settings_save_and_can_be_left(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    save_config("https://api.example.com", "hots_pat_abc", str(tmp_path))

    config.set_beta_channel_enabled(True)
    assert config.is_beta_channel_enabled() is True
    assert load_config().beta_channel_enabled is True

    # The settings form doesn't carry the flag: saving it must not drop the opt-in.
    save_config("https://api.example.com", "hots_pat_abc", str(tmp_path), auto_update_enabled=False)
    assert config.is_beta_channel_enabled() is True
    assert json.loads(config_file_path().read_text(encoding="utf-8"))["accessToken"] == "hots_pat_abc"

    config.set_beta_channel_enabled(False)
    assert config.is_beta_channel_enabled() is False
    assert "betaChannelEnabled" not in json.loads(config_file_path().read_text(encoding="utf-8"))
    assert load_config().auto_update_enabled is False
