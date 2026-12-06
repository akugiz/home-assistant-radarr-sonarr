"""Standalone Radarr and Sonarr activity integration."""

import logging
from pathlib import Path

from aiohttp import ClientError
import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.components.lovelace.const import LOVELACE_DATA
from homeassistant.core import HomeAssistant

from .activity import GRABS, grab_release, read_activity, search_releases, series_episodes
from .const import CARD_RESOURCE_URL, CARD_URL_PATH, DOMAIN, VIEWERS

_LOGGER = logging.getLogger(__name__)


async def _async_register_card_resource(hass: HomeAssistant) -> None:
    """Add or update the card resource when Lovelace uses storage mode."""
    lovelace_data = hass.data.get(LOVELACE_DATA)
    resources = getattr(lovelace_data, "resources", None)

    if resources is None or not hasattr(resources, "async_create_item"):
        _LOGGER.warning(
            "Could not automatically register the Seerr card resource. "
            "Lovelace YAML mode requires adding %s as a module manually",
            CARD_RESOURCE_URL,
        )
        return

    await resources.async_get_info()
    for item in resources.async_items():
        current_url = item.get("url", "")
        if current_url.split("?", 1)[0] != CARD_URL_PATH:
            continue
        if current_url != CARD_RESOURCE_URL or item.get("type") != "module":
            await resources.async_update_item(
                item["id"],
                {"res_type": "module", "url": CARD_RESOURCE_URL},
            )
        return

    await resources.async_create_item(
        {"res_type": "module", "url": CARD_RESOURCE_URL}
    )


def allowed_viewer(hass, connection, msg):
    viewers = hass.data.get(DOMAIN)
    user = connection.user
    if viewers is None or not user.is_active or not (user.is_admin or user.id in viewers):
        connection.send_error(msg["id"], "unauthorized", "Ask an administrator to add you to Allowed viewers.")
        return False
    return True


@websocket_api.websocket_command(
    {
        vol.Required("type"): "radarr_sonarr_activity/activity",
        vol.Required("apps"): vol.All([vol.In(["radarr", "sonarr"])], vol.Length(min=1, max=2)),
        vol.Required("sections"): vol.All([vol.In(["queue", "history", "library"])], vol.Length(min=1, max=2)),
    }
)
@websocket_api.async_response
async def websocket_activity(hass, connection, msg) -> None:
    """Read media activity for administrators and allowed household members."""
    if not allowed_viewer(hass, connection, msg):
        return
    connection.send_result(msg["id"], await read_activity(hass, msg["apps"], msg["sections"]))


@websocket_api.websocket_command({
    vol.Required("type"): "radarr_sonarr_activity/movie_releases",
    vol.Required("server_id"): str,
    vol.Required("movie_id"): vol.All(int, vol.Range(min=1)),
})
@websocket_api.async_response
async def websocket_movie_releases(hass, connection, msg):
    if not allowed_viewer(hass, connection, msg):
        return
    entry = next((e for e in hass.config_entries.async_loaded_entries("radarr")
                  if e.entry_id == msg["server_id"]), None)
    if entry is None:
        connection.send_error(msg["id"], "unknown_server", "Radarr is no longer connected.")
        return
    try:
        results = await search_releases(hass, entry, msg["movie_id"],
                                       connection.user.id if connection.user.is_admin else None)
    except (TimeoutError, ClientError, ValueError):
        connection.send_error(msg["id"], "search_failed", "Search failed. Check Radarr and its indexers.")
        return
    connection.send_result(msg["id"], results)


@websocket_api.websocket_command({
    vol.Required("type"): "radarr_sonarr_activity/sonarr_search",
    vol.Required("server_id"): str,
    vol.Required("series_id"): vol.All(int, vol.Range(min=1)),
    vol.Optional("episode_id"): vol.All(int, vol.Range(min=1)),
})
@websocket_api.async_response
async def websocket_sonarr_search(hass, connection, msg):
    if not allowed_viewer(hass, connection, msg):
        return
    entry = next((e for e in hass.config_entries.async_loaded_entries("sonarr")
                  if e.entry_id == msg["server_id"]), None)
    if entry is None:
        connection.send_error(msg["id"], "unknown_server", "Sonarr is no longer connected.")
        return
    try:
        episodes = await series_episodes(hass, entry, msg["series_id"])
        if "episode_id" not in msg:
            connection.send_result(msg["id"], episodes)
            return
        if not any(ep["id"] == msg["episode_id"] for ep in episodes):
            connection.send_error(msg["id"], "unknown_episode", "Episode is no longer in this series.")
            return
        results = await search_releases(hass, entry, msg["episode_id"],
                                        connection.user.id if connection.user.is_admin else None,
                                        series_id=msg["series_id"])
    except (TimeoutError, ClientError, ValueError):
        connection.send_error(msg["id"], "search_failed", "Search failed. Check Sonarr and its indexers.")
        return
    connection.send_result(msg["id"], results)


@websocket_api.websocket_command({
    vol.Required("type"): "radarr_sonarr_activity/grab_release",
    vol.Required("server_id"): str,
    vol.Optional("app", default="radarr"): vol.In(["radarr", "sonarr"]),
    vol.Required("token"): str,
})
@websocket_api.require_admin
@websocket_api.async_response
async def websocket_grab_release(hass, connection, msg):
    if not allowed_viewer(hass, connection, msg):
        return
    entry = next((e for e in hass.config_entries.async_loaded_entries(msg["app"])
                  if e.entry_id == msg["server_id"]), None)
    if entry is None:
        connection.send_error(msg["id"], "unknown_server", "The selected server is no longer connected.")
        return
    try:
        await grab_release(hass, entry, msg["token"], connection.user.id)
    except ValueError as err:
        connection.send_error(msg["id"], "grab_failed", str(err))
        return
    except (TimeoutError, ClientError):
        connection.send_error(msg["id"], "grab_unknown", "Check the server queue before trying again.")
        return
    connection.send_result(msg["id"])


async def async_setup(hass, config):
    await hass.http.async_register_static_paths([
        StaticPathConfig("/radarr_sonarr_activity", str(Path(__file__).parent / "frontend"), True)
    ])
    websocket_api.async_register_command(hass, websocket_sonarr_search)
    websocket_api.async_register_command(hass, websocket_grab_release)
    websocket_api.async_register_command(hass, websocket_movie_releases)
    websocket_api.async_register_command(hass, websocket_activity)
    return True


async def async_setup_entry(hass, entry):
    await _async_register_card_resource(hass)
    hass.data[DOMAIN] = frozenset(entry.data.get(VIEWERS, []))
    return True


async def async_unload_entry(hass, entry):
    hass.data.pop(GRABS, None)
    hass.data.pop(DOMAIN, None)
    return True
