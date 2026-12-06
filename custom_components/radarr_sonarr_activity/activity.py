"""Read queue and history from Home Assistant's configured Radarr/Sonarr servers."""

import asyncio

from aiohttp import ClientError
from homeassistant.const import CONF_API_KEY, CONF_URL, CONF_VERIFY_SSL
from homeassistant.helpers.aiohttp_client import async_get_clientsession


def activity_row(record, section):
    movie = record.get("movie") or {}
    series = record.get("series") or {}
    episode = record.get("episode") or {}
    title = movie.get("title") or series.get("title") or record.get("sourceTitle") or record.get("title") or "Unknown title"
    if episode.get("seasonNumber") is not None and episode.get("episodeNumber") is not None:
        title += f" · S{episode['seasonNumber']:02}E{episode['episodeNumber']:02}"
    if section == "history":
        return {"title": title, "state": record.get("eventType"), "date": record.get("date")}

    size, left = record.get("size"), record.get("sizeleft")
    percent = None
    if isinstance(size, (int, float)) and size > 0 and isinstance(left, (int, float)):
        percent = round(max(0, min(100, 100 * (1 - left / size))), 1)
    tracked = record.get("trackedDownloadState")
    state = record.get("status") if tracked in (None, "downloading") else tracked
    messages = [record["errorMessage"]] if record.get("errorMessage") else []
    for group in record.get("statusMessages") or []:
        messages.extend(group.get("messages") or [])
    return {"title": title, "state": state, "percent": percent, "eta": record.get("timeleft"),
            "severity": record.get("trackedDownloadStatus"), "messages": messages}


async def fetch_section(hass, entry, section):
    """Fetch one bounded page without forwarding credentials to redirects."""
    app = entry.domain
    base = entry.data[CONF_URL].rstrip("/")
    if not base.endswith("/api/v3"):
        base += "/api/v3"
    params = {"page": "1", "pageSize": "15"}
    params.update({"includeMovie": "true"} if app == "radarr" else {"includeSeries": "true", "includeEpisode": "true"})
    if section == "history":
        params.update(sortKey="date", sortDirection="descending")
    result = {"app": app, "server": entry.title, "section": section}
    try:
        session = async_get_clientsession(hass, entry.data.get(CONF_VERIFY_SSL, True))
        async with asyncio.timeout(12):
            async with session.get(
                f"{base}/{section}", params=params, headers={"X-Api-Key": entry.data[CONF_API_KEY]},
                allow_redirects=False,
            ) as response:
                if response.status != 200:
                    return {**result, "error": f"HTTP {response.status}. Check the integration connection."}
                data = await response.json()
        records = data["records"]
        return {**result, "total": data["totalRecords"], "rows": [activity_row(r, section) for r in records]}
    except (TimeoutError, ClientError, KeyError, TypeError, ValueError):
        return {**result, "error": "Could not read activity. Check the integration connection."}


async def read_activity(hass, apps, sections):
    batches = []
    missing = []
    for app in dict.fromkeys(apps):
        entries = list(hass.config_entries.async_loaded_entries(app))
        if not entries:
            missing.append(app)
        for entry in entries:
            for section in dict.fromkeys(sections):
                batches.append(fetch_section(hass, entry, section))
    return {"sources": await asyncio.gather(*batches), "missing": missing}
