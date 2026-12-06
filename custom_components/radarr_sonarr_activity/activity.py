"""Read queue and history from Home Assistant's configured Radarr/Sonarr servers."""

import asyncio
import secrets
from datetime import datetime, timezone
from time import monotonic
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
                batches.append(library_source(hass, entry) if section == "library" else fetch_section(hass, entry, section))
    return {"sources": await asyncio.gather(*batches), "missing": missing}

async def library_snapshot(hass, entry):
    """Classify Radarr movies and Sonarr episodes across the library."""
    app = entry.domain
    base = entry.data[CONF_URL].rstrip("/")
    if not base.endswith("/api/v3"):
        base += "/api/v3"
    session = async_get_clientsession(hass, entry.data.get(CONF_VERIFY_SSL, True))

    async def get(path, **params):
        async with asyncio.timeout(15):
            async with session.get(f"{base}/{path}", params=params,
                                   headers={"X-Api-Key": entry.data[CONF_API_KEY]},
                                   allow_redirects=False) as response:
                if response.status != 200:
                    raise ValueError(f"HTTP {response.status}")
                return await response.json()

    queued = set()
    page = 1
    while True:
        batch = await get("queue", page=page, pageSize=100)
        records = batch["records"]
        id_field = "movieId" if app == "radarr" else "episodeId"
        queued.update(row[id_field] for row in records if row.get(id_field))
        if not records or page * 100 >= batch["totalRecords"]:
            break
        page += 1

    groups = {}
    now = datetime.now(timezone.utc)

    def collect(media, unit, released, monitored, episode=None):
        if unit["id"] in queued:
            category = "queued"
        elif unit.get("hasFile"):
            category = "downloaded" if monitored else "unmonitored"
        elif released is False:
            category = "unreleased"
        elif released is True:
            category = "missing" if monitored else "optional"
        else:
            return
        key = (category, media["id"])
        if key not in groups:
            groups[key] = {"title": media["title"], "poster": poster_url(media),
                           "media_id": media["id"], "category": category, "episodes": []}
        if episode:
            groups[key]["episodes"].append(episode)

    if app == "radarr":
        for movie in await get("movie"):
            collect(movie, movie, movie.get("isAvailable"), movie.get("monitored"))
    else:
        series = await get("series")
        async def collect_series(show):
            for ep in await get("episode", seriesId=show["id"]):
                date = ep.get("airDateUtc")
                released = datetime.fromisoformat(date.replace("Z", "+00:00")) <= now if date else None
                collect(show, ep, released, show.get("monitored") and ep.get("monitored"),
                        f"S{ep['seasonNumber']:02}E{ep['episodeNumber']:02}")
        for offset in range(0, len(series), 4):
            await asyncio.gather(*(collect_series(show) for show in series[offset:offset+4]))
    return sorted(groups.values(), key=lambda row: row["title"].casefold())


async def library_source(hass, entry):
    source = {"app": entry.domain, "server": entry.title, "server_id": entry.entry_id, "section": "library"}
    cache = hass.data.setdefault("radarr_sonarr_activity_library_cache", {})
    stamp, task = cache.get(entry.entry_id, (0, None))
    if task is None or (task.done() and monotonic() - stamp > 120):
        task = hass.async_create_task(library_snapshot(hass, entry))
        cache[entry.entry_id] = (monotonic(), task)
    try:
        return {**source, "rows": await asyncio.shield(task)}
    except (TimeoutError, ClientError, KeyError, TypeError, ValueError):
        cache.pop(entry.entry_id, None)
        return {**source, "error": "Could not read the library. Check the integration connection."}

GRABS = "radarr_sonarr_activity_grabs"


async def search_records(hass, entry, path, params):
    """Read episode or release records from the configured server."""
    base = entry.data[CONF_URL].rstrip("/")
    if not base.endswith("/api/v3"):
        base += "/api/v3"
    session = async_get_clientsession(hass, entry.data.get(CONF_VERIFY_SSL, True))
    async with asyncio.timeout(90):
        async with session.get(
            f"{base}/{path}", params=params,
            headers={"X-Api-Key": entry.data[CONF_API_KEY]}, allow_redirects=False,
        ) as response:
            if response.status != 200:
                raise ValueError(f"Server returned HTTP {response.status}")
            rows = await response.json()
    if not isinstance(rows, list):
        raise ValueError("Invalid server response")
    return rows


async def series_episodes(hass, entry, series_id):
    rows = await search_records(hass, entry, "episode", {"seriesId": series_id})
    return sorted(
        [{key: ep.get(key) for key in ("id", "seasonNumber", "episodeNumber", "title")}
         for ep in rows if ep.get("seriesId") == series_id and ep.get("id")],
        key=lambda ep: (ep["seasonNumber"], ep["episodeNumber"]),
    )


async def search_releases(hass, entry, media_id, admin_id=None, series_id=None):
    tv = entry.domain == "sonarr"
    field = "episodeId" if tv else "movieId"
    releases = await search_records(hass, entry, "release", {field: media_id})
    result = []
    if admin_id:
        cache = hass.data.setdefault(GRABS, {})
        now = monotonic()
        for token in [key for key, value in cache.items() if value[0] <= now]:
            del cache[token]
    for row in releases:
        record = {key: row.get(key) for key in
                  ("title", "indexer", "protocol", "size", "ageHours", "seeders", "leechers", "rejected")}
        record["quality"] = ((row.get("quality") or {}).get("quality") or {}).get("name")
        record["languages"] = [language["name"] for language in row.get("languages") or [] if language.get("name")]
        record["rejections"] = row.get("rejections") or []
        if tv:
            matches = row.get("mappedSeriesId") in (None, 0, series_id) and row.get("episodeRequested") is not False
            if row.get("episodeIds"):
                matches = matches and media_id in row["episodeIds"]
            record["fullSeason"] = bool(row.get("fullSeason"))
        else:
            matches = row.get("mappedMovieId") in (None, 0, media_id)
        if (admin_id and row.get("guid") and row.get("indexerId")
                and matches):
            token = secrets.token_urlsafe(24)
            payload = {"guid": row["guid"], "indexerId": row["indexerId"], field: media_id}
            cache[token] = (now + 600, admin_id, entry.entry_id, payload)
            record["grab_token"] = token
        result.append(record)
    return result

async def grab_release(hass, entry, token, admin_id):
    """Submit one selected search result to Radarr's configured download client."""
    cache = hass.data.get(GRABS, {})
    selection = cache.get(token)
    if not selection or selection[0] <= monotonic() or selection[1:3] != (admin_id, entry.entry_id):
        raise ValueError("Selection expired or unavailable. Search again.")
    payload = cache.pop(token)[3]
    base = entry.data[CONF_URL].rstrip("/")
    if not base.endswith("/api/v3"):
        base += "/api/v3"
    session = async_get_clientsession(hass, entry.data.get(CONF_VERIFY_SSL, True))
    async with asyncio.timeout(60):
        async with session.post(
            f"{base}/release", json=payload, headers={"X-Api-Key": entry.data[CONF_API_KEY]},
            allow_redirects=False,
        ) as response:
            if response.status == 404:
                raise ValueError("Search result expired. Search again.")
            if not 200 <= response.status < 300:
                raise ValueError(f"{entry.domain.capitalize()} declined the download (HTTP {response.status}). Check its Activity and logs.")
