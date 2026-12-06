"""Read queue and history from Home Assistant's configured Radarr/Sonarr servers."""

import asyncio
from urllib.parse import urlsplit

from aiohttp import ClientError
from homeassistant.const import CONF_API_KEY, CONF_URL, CONF_VERIFY_SSL
from homeassistant.helpers.aiohttp_client import async_get_clientsession


def poster_url(media):
    """Use public artwork supplied by the service, never its authenticated local URL."""
    candidates = [media.get("remotePoster")]
    candidates.extend(image.get("remoteUrl") for image in media.get("images") or []
                      if image.get("coverType") == "poster")
    for url in candidates:
        if isinstance(url, str):
            try:
                parts = urlsplit(url)
            except ValueError:
                continue
            if (parts.scheme == "https" and parts.hostname and not parts.username
                    and not parts.password and not parts.query and not parts.fragment):
                return url
    return None


def activity_row(record, section):
    movie = record.get("movie") or {}
    series = record.get("series") or {}
    episode = record.get("episode") or {}
    title = movie.get("title") or series.get("title") or record.get("sourceTitle") or record.get("title") or "Unknown title"
    media = movie or series
    base = {
        "title": title,
        "media_id": media.get("id") or record.get("movieId") or record.get("seriesId"),
        "poster": poster_url(media),
        "episode": None,
        "monitored": movie.get("monitored") if movie else episode.get("monitored"),
        "has_file": movie.get("hasFile") if movie else episode.get("hasFile", record.get("episodeHasFile")),
        "released": movie.get("isAvailable") if movie else None,
    }
    if episode.get("seasonNumber") is not None and episode.get("episodeNumber") is not None:
        base["episode"] = f"S{episode['seasonNumber']:02}E{episode['episodeNumber']:02}"
    if section == "history":
        return {**base, "state": record.get("eventType"), "date": record.get("date")}

    size, left = record.get("size"), record.get("sizeleft")
    percent = None
    if isinstance(size, (int, float)) and size > 0 and isinstance(left, (int, float)):
        percent = round(max(0, min(100, 100 * (1 - left / size))), 1)
    tracked = record.get("trackedDownloadState")
    state = record.get("status") if tracked in (None, "downloading") else tracked
    messages = [record["errorMessage"]] if record.get("errorMessage") else []
    for group in record.get("statusMessages") or []:
        messages.extend(group.get("messages") or [])
    return {**base, "state": state, "percent": percent, "eta": record.get("timeleft"),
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
    result = {"app": app, "server": entry.title, "server_id": entry.entry_id, "section": section}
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
